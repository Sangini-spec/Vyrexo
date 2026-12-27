/**
 * Sole Admin Promotion & Verification Script
 * ------------------------------------------
 * Enforces the single-admin rule: ONLY sanginitripathi8@gmail.com can hold
 * role = "admin". Refuses to promote any other email and demotes any stray
 * admin records found in Supabase Postgres or the local .data/ JSON store.
 *
 * Usage:
 *   npx tsx scripts/promote-admin.ts --email sanginitripathi8@gmail.com
 *   # or:
 *   node --experimental-strip-types scripts/promote-admin.ts --email sanginitripathi8@gmail.com
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const SOLE_ADMIN_EMAIL = "sanginitripathi8@gmail.com";

function parseEmailArg(): string {
  const idx = process.argv.indexOf("--email");
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim().toLowerCase();
  }
  const eq = process.argv.find((a) => a.startsWith("--email="));
  if (eq) return eq.slice("--email=".length).trim().toLowerCase();
  return SOLE_ADMIN_EMAIL;
}

async function main() {
  const email = parseEmailArg();

  if (email !== SOLE_ADMIN_EMAIL) {
    console.error(
      `REFUSED: Only ${SOLE_ADMIN_EMAIL} is permitted to hold the admin role. Received: "${email}".`
    );
    process.exit(1);
  }

  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const now = new Date().toISOString();

  if (
    supabaseUrl &&
    serviceKey &&
    !supabaseUrl.includes("your-project.supabase.co") &&
    !supabaseUrl.includes("placeholder.supabase.co")
  ) {
    const reqFromFrontend = createRequire(
      path.resolve(process.cwd(), "frontend", "package.json")
    );
    const { createClient } = reqFromFrontend("@supabase/supabase-js") as {
      createClient: (url: string, key: string, opts?: Record<string, unknown>) => any;
    };
    const client = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Demote any stray non-sole admin records
    await client
      .from("app_users")
      .update({ role: "user", updated_at: now })
      .neq("email", SOLE_ADMIN_EMAIL)
      .eq("role", "admin");

    const { data: existing } = await client
      .from("app_users")
      .select("*")
      .eq("email", SOLE_ADMIN_EMAIL)
      .maybeSingle();

    if (existing) {
      const { error } = await client
        .from("app_users")
        .update({
          role: "admin",
          build_access_status: "APPROVED",
          approved_at: existing.approved_at || now,
          updated_at: now,
        })
        .eq("id", existing.id);
      if (error) throw error;
      console.log(`[supabase] Verified sole admin: ${SOLE_ADMIN_EMAIL} (${existing.id})`);
    } else {
      const { error } = await client.from("app_users").insert({
        id: "b636edec-74a0-4961-8521-887fd8a90c69",
        email: SOLE_ADMIN_EMAIL,
        display_name: "Sangini Tripathi",
        role: "admin",
        build_access_status: "APPROVED",
        approved_at: now,
        approved_by: "scripts/promote-admin.ts",
        is_guest: false,
        created_at: now,
        updated_at: now,
      });
      if (error) throw error;
      console.log(`[supabase] Created & promoted sole admin: ${SOLE_ADMIN_EMAIL}`);
    }

    await client.from("audit_logs").insert({
      id: `aud_${Date.now().toString(36)}_promote`,
      actor_id: "cli",
      actor_email: "system-cli",
      action: "ADMIN_PROMOTED_VERIFIED",
      target_type: "app_user",
      target_id: SOLE_ADMIN_EMAIL,
      after_state: { role: "admin", build_access_status: "APPROVED" },
      comment: "Verified sole admin via scripts/promote-admin.ts",
    });
    return;
  }

  // Local JSON fallback store (.data/access-control/)
  const acDir = path.resolve(process.cwd(), ".data", "access-control");
  fs.mkdirSync(acDir, { recursive: true });
  const usersPath = path.join(acDir, "users.json");
  const auditPath = path.join(acDir, "audit-logs.json");

  const users: Array<Record<string, any>> = fs.existsSync(usersPath)
    ? JSON.parse(fs.readFileSync(usersPath, "utf-8"))
    : [];

  for (const u of users) {
    if (String(u.email || "").toLowerCase() !== SOLE_ADMIN_EMAIL && u.role === "admin") {
      u.role = "user";
      u.updatedAt = now;
    }
  }

  const found = users.find((u) => String(u.email || "").toLowerCase() === SOLE_ADMIN_EMAIL);
  if (found) {
    found.role = "admin";
    found.buildAccessStatus = "APPROVED";
    found.approvedAt = found.approvedAt || now;
    found.updatedAt = now;
  } else {
    users.push({
      id: "b636edec-74a0-4961-8521-887fd8a90c69",
      email: SOLE_ADMIN_EMAIL,
      displayName: "Sangini Tripathi",
      role: "admin",
      buildAccessStatus: "APPROVED",
      approvedAt: now,
      approvedBy: "scripts/promote-admin.ts",
      expiresAt: null,
      apiQuotaLimit: null,
      apiQuotaUsed: 0,
      isGuest: false,
      createdAt: now,
      updatedAt: now,
    });
  }

  fs.writeFileSync(usersPath, JSON.stringify(users, null, 2), "utf-8");

  const audits: Array<Record<string, any>> = fs.existsSync(auditPath)
    ? JSON.parse(fs.readFileSync(auditPath, "utf-8"))
    : [];
  audits.unshift({
    id: `aud_${Date.now().toString(36)}_promote`,
    actorId: "cli",
    actorEmail: "system-cli",
    action: "ADMIN_PROMOTED_VERIFIED",
    targetType: "app_user",
    targetId: SOLE_ADMIN_EMAIL,
    beforeState: null,
    afterState: { role: "admin", buildAccessStatus: "APPROVED" },
    comment: "Verified sole admin via scripts/promote-admin.ts",
    ipPrefix: "local",
    createdAt: now,
  });
  fs.writeFileSync(auditPath, JSON.stringify(audits.slice(0, 1000), null, 2), "utf-8");

  console.log(`[json-store] Verified sole admin: ${SOLE_ADMIN_EMAIL}`);
}

main().catch((err) => {
  console.error("Failed:", err?.message || err);
  process.exit(1);
});
