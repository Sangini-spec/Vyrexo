import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  analyzeWholeSentenceSemantics,
  detectExplicitRenameIntent,
  hasExplicitNewProjectIntent,
  hasIterativeEditKeywords,
  sanitizeProjectBrandName,
  extractProjectName,
} from "@/lib/project-spec";
import { enforceOpenRateLimit } from "@/lib/access-control/guard";
import { RATE_POLICIES } from "@/lib/access-control/rate-limit";

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

type BuildMode = "new_build" | "iterate_existing" | "rename_project" | "none";

export async function POST(req: NextRequest) {
  const rateGate = await enforceOpenRateLimit(req, "/api/intent", RATE_POLICIES.chat);
  if (!rateGate.allowed) return rateGate.response;
  try {
    const body = await req.json();
    const text: string = (body.text || body.message || "").trim();
    const isCurrentlyBuilding: boolean = Boolean(body.isCurrentlyBuilding ?? body.isBuilding);
    const hasExistingProject: boolean = Boolean(body.hasExistingProject);
    const existingProjectTitle: string = typeof body.existingProjectTitle === "string" ? body.existingProjectTitle.trim() : "";
    const history: Array<{ role: string; content: string }> = Array.isArray(body.history)
      ? body.history.slice(-16)
      : [];

    const baseline = analyzeWholeSentenceSemantics(text, {
      isCurrentlyBuilding,
      hasExistingProject,
      history,
    });

    const renameIntent = detectExplicitRenameIntent(text);
    const wantsBrandNew = hasExplicitNewProjectIntent(text);

    const resolveBaselineBuildMode = (intent: string): BuildMode => {
      if (intent !== "EXECUTE_BUILD") return "none";
      if (renameIntent?.isRename && renameIntent.toName && (hasExistingProject || renameIntent.fromName)) {
        return "rename_project";
      }
      if (hasExistingProject && !wantsBrandNew) {
        return "iterate_existing";
      }
      return "new_build";
    };

    const baselineBuildMode = resolveBaselineBuildMode(baseline.intent);
    const baselineSuggestedName =
      baselineBuildMode === "rename_project" && renameIntent?.toName
        ? renameIntent.toName
        : baselineBuildMode === "iterate_existing" && existingProjectTitle
        ? existingProjectTitle
        : extractProjectName(text, history);

    if (!text) {
      return NextResponse.json({
        ...baseline,
        buildMode: "none" as BuildMode,
        suggestedProjectName: existingProjectTitle || undefined,
      });
    }

    // Fast certainty paths where deterministic whole-sentence syntax is already 100% unambiguous
    if (baseline.intent === "TERMINATE_BUILD" || baseline.intent === "PAUSE_OR_SILENCE") {
      return NextResponse.json({
        ...baseline,
        buildMode: "none" as BuildMode,
      });
    }

    // Fast certainty path for unambiguous rename commands on an existing project
    if (baselineBuildMode === "rename_project" && renameIntent?.toName) {
      return NextResponse.json({
        intent: "EXECUTE_BUILD",
        isBuildTermination: false,
        isGuidanceOrQuestion: false,
        isPauseOrSilence: false,
        isAffirmativeBuildCommand: true,
        buildMode: "rename_project" as BuildMode,
        renameFrom: renameIntent.fromName || existingProjectTitle || undefined,
        renameTo: renameIntent.toName,
        hasAdditionalChanges: renameIntent.hasAdditionalChanges,
        suggestedProjectName: renameIntent.toName,
        goalSummary: `Rename the existing application${renameIntent.fromName ? ` from ${renameIntent.fromName}` : ""} to ${renameIntent.toName}.`,
        reasoning: "Explicit request to rename the active application.",
      });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return NextResponse.json({
        ...baseline,
        buildMode: baselineBuildMode,
        suggestedProjectName: baselineSuggestedName,
        renameFrom: renameIntent?.fromName,
        renameTo: renameIntent?.toName,
        hasAdditionalChanges: renameIntent?.hasAdditionalChanges,
      });
    }

    const recentHistoryText = history
      .map((h) => `${h.role === "user" ? "User" : "Rex"}: ${(h.content || "").slice(0, 600)}`)
      .join("\n");

    const prompt = `Analyze the FULL semantic meaning of the user's complete message (EVERY sentence, paragraph, requirement, and nuance — never just the first sentence or isolated keywords).

Context:
- Is Rex currently building an application right now? ${isCurrentlyBuilding ? "YES" : "NO"}
- Does this session already have an active project? ${hasExistingProject ? "YES" : "NO"}
${existingProjectTitle ? `- Active project title: "${existingProjectTitle}"\n` : ""}${recentHistoryText ? `- Conversation history (oldest to newest):\n${recentHistoryText}\n` : ""}
User's complete message:
"""
${text}
"""

Tasks:
1. Classify "intent" into EXACTLY ONE of:
   - "TERMINATE_BUILD": ONLY when Rex is currently building (YES) OR the user explicitly asks to cancel/stop a software build/project.
   - "PAUSE_OR_SILENCE": Asking Rex to pause speaking, wait, hold on, or listen while they finish talking.
   - "GUIDANCE_OR_CONVERSATION": Questions, mentoring/guidance, brainstorming, withdrawing a conversational question when no build is running, or normal dialogue WITHOUT asking to build/modify/rename code right now.
   - "EXECUTE_BUILD": Affirmatively instructing Rex to build a new app, modify/improve an existing app, or rename the existing app right now.
2. Classify "buildMode":
   - "none" if intent is not EXECUTE_BUILD.
   - "rename_project" if the user is asking to rename/rebrand an existing application (fill renameFrom and renameTo).
   - "iterate_existing" if an active project already exists in this session AND the user is asking for edits, updates, fixes, features, UI changes, or enhancements — unless they explicitly ask to discard it and build a brand-new separate app from scratch.
   - "new_build" if no active project exists OR the user explicitly asked for a brand-new separate app from scratch.
3. Produce "suggestedProjectName":
   - For "rename_project": the exact new name requested by the user.
   - For "iterate_existing": keep the existing project title "${existingProjectTitle || ""}".
   - For "new_build": invent a crisp, authentic, memorable product name (1–2 words, TitleCase/CamelCase like "VelvetNote", "NightShift Care", "PulseFit", "BarbieShows") inspired by the FULL paragraph's purpose and domain. NEVER use filler words from the start of the sentence like "AbsolutelyIdea", "NameSomething", "IWant", "StartBuild", or "AppProject".
4. Produce "goalSummary": a concise 1–2 sentence synthesis capturing ALL key requirements across the user's entire paragraph and conversation history.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.8-flash",
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            intent: {
              type: Type.STRING,
              description: "One of: TERMINATE_BUILD, PAUSE_OR_SILENCE, GUIDANCE_OR_CONVERSATION, EXECUTE_BUILD",
            },
            buildMode: {
              type: Type.STRING,
              description: "One of: none, new_build, iterate_existing, rename_project",
            },
            suggestedProjectName: {
              type: Type.STRING,
              description: "Clean, memorable product/brand name (never filler words).",
            },
            renameFrom: {
              type: Type.STRING,
              description: "Old app name if buildMode is rename_project.",
            },
            renameTo: {
              type: Type.STRING,
              description: "New app name if buildMode is rename_project.",
            },
            goalSummary: {
              type: Type.STRING,
              description: "1-2 sentence synthesis of every requirement in the full message and chat history.",
            },
            reasoning: {
              type: Type.STRING,
              description: "Brief 1-sentence explanation of the whole-message meaning.",
            },
          },
          required: ["intent", "buildMode", "reasoning"],
        },
      },
    });

    const rawJson = (response.text || "").trim();
    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      const llmIntent = parsed.intent as
        | "TERMINATE_BUILD"
        | "PAUSE_OR_SILENCE"
        | "GUIDANCE_OR_CONVERSATION"
        | "EXECUTE_BUILD";

      // If baseline detected explicit guidance ("guide me first", "don't know how to build", "how can we build...?"),
      // never allow a false-positive EXECUTE_BUILD override.
      if (baseline.isGuidanceOrQuestion && llmIntent === "EXECUTE_BUILD" && text.includes("?")) {
        return NextResponse.json({
          ...baseline,
          buildMode: "none" as BuildMode,
          suggestedProjectName: sanitizeProjectBrandName(parsed.suggestedProjectName || "") || baselineSuggestedName,
          goalSummary: parsed.goalSummary,
        });
      }

      if (
        llmIntent === "TERMINATE_BUILD" ||
        llmIntent === "PAUSE_OR_SILENCE" ||
        llmIntent === "GUIDANCE_OR_CONVERSATION" ||
        llmIntent === "EXECUTE_BUILD"
      ) {
        let resolvedMode: BuildMode = "none";
        if (llmIntent === "EXECUTE_BUILD") {
          const rawMode = String(parsed.buildMode || "").trim();
          if (rawMode === "rename_project") {
            resolvedMode = "rename_project";
          } else if (hasExistingProject && !wantsBrandNew) {
            resolvedMode = "iterate_existing";
          } else if (rawMode === "iterate_existing" || rawMode === "new_build") {
            resolvedMode = rawMode;
          } else {
            resolvedMode = baselineBuildMode !== "none" ? baselineBuildMode : "new_build";
          }
        }

        const sanitizedSuggested = sanitizeProjectBrandName(parsed.suggestedProjectName || "");
        const sanitizedRenameTo = sanitizeProjectBrandName(parsed.renameTo || "") || renameIntent?.toName;
        const sanitizedRenameFrom = sanitizeProjectBrandName(parsed.renameFrom || "") || renameIntent?.fromName;

        // If an existing project is present and the user used iterative phrasing, never force a new build
        if (
          llmIntent === "EXECUTE_BUILD" &&
          hasExistingProject &&
          !wantsBrandNew &&
          hasIterativeEditKeywords(text) &&
          resolvedMode === "new_build"
        ) {
          resolvedMode = "iterate_existing";
        }

        return NextResponse.json({
          intent: llmIntent,
          isBuildTermination: llmIntent === "TERMINATE_BUILD",
          isGuidanceOrQuestion: llmIntent === "GUIDANCE_OR_CONVERSATION",
          isPauseOrSilence: llmIntent === "PAUSE_OR_SILENCE",
          isAffirmativeBuildCommand: llmIntent === "EXECUTE_BUILD",
          buildMode: resolvedMode,
          suggestedProjectName:
            resolvedMode === "rename_project"
              ? sanitizedRenameTo || baselineSuggestedName
              : resolvedMode === "iterate_existing" && existingProjectTitle
              ? existingProjectTitle
              : sanitizedSuggested || baselineSuggestedName,
          renameFrom: resolvedMode === "rename_project" ? sanitizedRenameFrom || existingProjectTitle || undefined : undefined,
          renameTo: resolvedMode === "rename_project" ? sanitizedRenameTo : undefined,
          hasAdditionalChanges: renameIntent?.hasAdditionalChanges ?? false,
          goalSummary: parsed.goalSummary,
          reasoning: parsed.reasoning || baseline.reasoning,
        });
      }
    }

    return NextResponse.json({
      ...baseline,
      buildMode: baselineBuildMode,
      suggestedProjectName: baselineSuggestedName,
    });
  } catch {
    return NextResponse.json({
      intent: "GUIDANCE_OR_CONVERSATION",
      isBuildTermination: false,
      isGuidanceOrQuestion: true,
      isPauseOrSilence: false,
      isAffirmativeBuildCommand: false,
      buildMode: "none" as BuildMode,
      reasoning: "Fallback on parse error",
    });
  }
}
