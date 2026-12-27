-- ==============================================================================
-- VYREXO ADDITIVE MIGRATION: Admin Test Portal, Feature Flags & Build Access
-- ==============================================================================
-- Strictly additive migration (CREATE TABLE IF NOT EXISTS, indexes, RLS).
-- Safe to run multiple times without destroying or altering existing tables.
-- Single-admin guarantee: ONLY sanginitripathi8@gmail.com may hold role = 'admin'.
-- ==============================================================================

-- 1. Application users (role + build access state + quota/expiry)
CREATE TABLE IF NOT EXISTS public.app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  build_access_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (build_access_status IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED', 'REVOKED')),
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  expires_at TIMESTAMPTZ,
  api_quota_limit INTEGER CHECK (api_quota_limit IS NULL OR api_quota_limit >= 0),
  api_quota_used INTEGER NOT NULL DEFAULT 0 CHECK (api_quota_used >= 0),
  is_guest BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_users_sole_admin_check CHECK (
    role = 'user' OR lower(email) = 'sanginitripathi8@gmail.com'
  )
);

CREATE INDEX IF NOT EXISTS idx_app_users_email_lower ON public.app_users (lower(email));
CREATE INDEX IF NOT EXISTS idx_app_users_build_status ON public.app_users (build_access_status);

-- 2. Build access requests queue (guests and unapproved users)
CREATE TABLE IF NOT EXISTS public.access_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  is_guest BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED')),
  admin_comment TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  requested_expiry TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_access_requests_status ON public.access_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_access_requests_user ON public.access_requests (user_id);

-- 3. Feature flags with visual before/after approval workflow
CREATE TABLE IF NOT EXISTS public.feature_flags (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'IN_TESTING'
    CHECK (status IN ('IN_TESTING', 'APPROVED', 'LIVE', 'REJECTED')),
  version INTEGER NOT NULL DEFAULT 1,
  previous_status TEXT,
  before_preview_url TEXT,
  after_preview_url TEXT,
  before_summary TEXT NOT NULL DEFAULT '',
  after_summary TEXT NOT NULL DEFAULT '',
  before_snapshot_json JSONB,
  after_snapshot_json JSONB,
  admin_comment TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feature_flags_status ON public.feature_flags (status, updated_at DESC);

-- 4. Admin TOTP 2FA credentials (AES-256-GCM encrypted secret + salted recovery hashes)
CREATE TABLE IF NOT EXISTS public.admin_totp_credentials (
  user_id TEXT PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  secret_encrypted TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_code_hashes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  last_used_step BIGINT NOT NULL DEFAULT 0,
  enrolled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Admin 2FA sessions (strict 30-minute idle & absolute timeout)
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  id TEXT PRIMARY KEY, -- SHA-256 hash of opaque session token
  user_id TEXT NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  idle_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  ip_prefix TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON public.admin_sessions (user_id, revoked_at);

-- 6. Immutable admin audit logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  before_state JSONB,
  after_state JSONB,
  comment TEXT,
  ip_prefix TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs (action);

-- 7. API usage & enforcement logs
CREATE TABLE IF NOT EXISTS public.api_usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  email TEXT,
  route TEXT NOT NULL,
  method TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('chat', 'build', 'admin')),
  provider TEXT,
  status_code INTEGER NOT NULL,
  allowed BOOLEAN NOT NULL,
  block_reason TEXT,
  quota_cost INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_usage_logs_created ON public.api_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_usage_logs_user ON public.api_usage_logs (user_id, created_at DESC);

-- ==============================================================================
-- Row-Level Security (RLS)
-- All writes & privileged reads happen server-side via SUPABASE_SERVICE_ROLE_KEY.
-- ==============================================================================
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_totp_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_usage_logs ENABLE ROW LEVEL SECURITY;

-- Users may read only their own profile row (never mutate role/status/quota directly)
DROP POLICY IF EXISTS "app_users_read_own" ON public.app_users;
CREATE POLICY "app_users_read_own"
  ON public.app_users FOR SELECT
  TO authenticated
  USING (auth.uid()::text = id OR lower(auth.jwt() ->> 'email') = lower(email));

-- Users may read only their own access requests
DROP POLICY IF EXISTS "access_requests_read_own" ON public.access_requests;
CREATE POLICY "access_requests_read_own"
  ON public.access_requests FOR SELECT
  TO authenticated
  USING (auth.uid()::text = user_id OR lower(auth.jwt() ->> 'email') = lower(email));

-- Anyone may read ONLY APPROVED/LIVE feature flags (IN_TESTING is strictly hidden)
DROP POLICY IF EXISTS "feature_flags_read_live" ON public.feature_flags;
CREATE POLICY "feature_flags_read_live"
  ON public.feature_flags FOR SELECT
  TO anon, authenticated
  USING (status IN ('APPROVED', 'LIVE'));

-- Admin TOTP, admin sessions, audit logs, and API usage logs have NO client policies
-- (default-deny for anon & authenticated; accessible only via server service role).

-- ==============================================================================
-- Seed / Backfill Existing Users
-- sanginitripathi8@gmail.com = SOLE admin + APPROVED
-- All other existing auth.users = role 'user' + auto-APPROVED for build access
-- ==============================================================================
INSERT INTO public.app_users (id, email, display_name, role, build_access_status, approved_at, approved_by, is_guest)
VALUES (
  'b636edec-74a0-4961-8521-887fd8a90c69',
  'sanginitripathi8@gmail.com',
  'Sangini Tripathi',
  'admin',
  'APPROVED',
  NOW(),
  'system-migration',
  FALSE
)
ON CONFLICT (email) DO UPDATE SET
  role = 'admin',
  build_access_status = 'APPROVED',
  approved_at = COALESCE(public.app_users.approved_at, NOW()),
  updated_at = NOW();

-- Auto-approve any other existing Supabase auth.users accounts (always role = 'user')
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'auth' AND table_name = 'users'
  ) THEN
    INSERT INTO public.app_users (id, email, display_name, role, build_access_status, approved_at, approved_by, is_guest)
    SELECT
      u.id::text,
      lower(u.email),
      COALESCE(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', split_part(u.email, '@', 1)),
      CASE WHEN lower(u.email) = 'sanginitripathi8@gmail.com' THEN 'admin' ELSE 'user' END,
      'APPROVED',
      NOW(),
      'system-migration',
      FALSE
    FROM auth.users u
    WHERE u.email IS NOT NULL
    ON CONFLICT (email) DO UPDATE SET
      role = CASE WHEN lower(EXCLUDED.email) = 'sanginitripathi8@gmail.com' THEN 'admin' ELSE 'user' END,
      build_access_status = 'APPROVED',
      approved_at = COALESCE(public.app_users.approved_at, NOW()),
      updated_at = NOW();
  END IF;
END $$;

-- Seed 2 realistic IN_TESTING feature flags for immediate visual approval testing
INSERT INTO public.feature_flags (
  id, key, name, description, status, version,
  before_summary, after_summary,
  before_snapshot_json, after_snapshot_json,
  created_by, updated_by
)
VALUES
(
  'flag_voice_stream_captions',
  'voice_stream_captions',
  'Live Voice Transcript Captions',
  'Displays a subtle real-time caption ribbon under the voice orb while Rex speaks or listens.',
  'IN_TESTING',
  1,
  'Voice orb shows only the animated ring state with no live spoken caption line until the turn completes.',
  'Compact single-line transcript caption appears directly below the voice orb with live barge-in highlight.',
  '{"surface":"Voice Orb Panel","controls":["Orb Ring","Mute Toggle"],"captionRibbon":false,"contrastRatio":"4.8:1"}'::jsonb,
  '{"surface":"Voice Orb Panel","controls":["Orb Ring","Mute Toggle","Live Caption Strip"],"captionRibbon":true,"contrastRatio":"7.2:1"}'::jsonb,
  'sanginitripathi8@gmail.com',
  'sanginitripathi8@gmail.com'
),
(
  'flag_inline_diff_preview',
  'inline_diff_preview',
  'Side-by-Side Build Diff Inspector',
  'Adds a compact changed-files diff toggle inside the workspace Preview header after a build finishes.',
  'IN_TESTING',
  1,
  'Workspace header offers Preview and Code tabs with full-file editor view only.',
  'Adds a Diff toggle displaying added/removed lines in tabular monospace alongside the live Preview.',
  '{"surface":"Workspace Header","tabs":["Preview","Code"],"diffToggle":false}'::jsonb,
  '{"surface":"Workspace Header","tabs":["Preview","Code","Diff"],"diffToggle":true,"lineNumbers":"tabular-nums"}'::jsonb,
  'sanginitripathi8@gmail.com',
  'sanginitripathi8@gmail.com'
)
ON CONFLICT (key) DO NOTHING;
