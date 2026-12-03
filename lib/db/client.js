import fs from "fs";
import path from "path";
import crypto from "crypto";
import pg from "pg";

const { Pool } = pg;

// Resolved data directory for fallback persistent store (uses /tmp on Vercel/serverless)
const DATA_DIR = process.env.VERCEL
  ? path.join("/tmp", "data")
  : path.join(process.cwd(), "data");
const FALLBACK_DB_FILE = path.join(DATA_DIR, "auth_db.json");

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!globalThis.__rawreplyPgPool) {
    globalThis.__rawreplyPgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl:
        !process.env.DATABASE_URL.includes("localhost") && !process.env.DATABASE_URL.includes("127.0.0.1")
          ? { rejectUnauthorized: false }
          : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }
  return globalThis.__rawreplyPgPool;
}

function sanitizeRole(role) {
  if (!role) return "member";
  if (typeof role === "object") {
    const raw = (role.name || role.id || "member").toLowerCase();
    if (raw.includes("owner") || raw.includes("admin")) return "owner";
    return "member";
  }
  return String(role).toLowerCase();
}

// Ensure local data directory and fallback database file exist
function getFallbackData() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(FALLBACK_DB_FILE)) {
    const initial = {
      users: [],
      organizations: [],
      organization_members: [],
      invitations: [],
      sessions: [],
      auth_tokens: [],
      system_audit_logs: [],
      instagram_accounts: [],
      instagram_media: [],
      automations: [],
      automation_executions: [],
      conversations: [],
      messages: [],
      comments: [],
      captured_leads: [],
      login_events: [],
      system_errors: [],
      webhook_events: [],
      subscriptions: [],
    };
    fs.writeFileSync(FALLBACK_DB_FILE, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }
  try {
    const raw = fs.readFileSync(FALLBACK_DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    let updated = false;
    if (!parsed.system_audit_logs) { parsed.system_audit_logs = []; updated = true; }
    if (!parsed.login_events) { parsed.login_events = []; updated = true; }
    if (!parsed.system_errors) { parsed.system_errors = []; updated = true; }
    if (!parsed.instagram_accounts) { parsed.instagram_accounts = []; updated = true; }
    if (!parsed.conversations) { parsed.conversations = []; updated = true; }
    if (!parsed.messages) { parsed.messages = []; updated = true; }
    if (!parsed.comments) { parsed.comments = []; updated = true; }
    if (!parsed.captured_leads) { parsed.captured_leads = []; updated = true; }
    if (!parsed.webhook_events) { parsed.webhook_events = []; updated = true; }
    if (!parsed.subscriptions) { parsed.subscriptions = []; updated = true; }
    if (!parsed.automations) { parsed.automations = []; updated = true; }
    if (!parsed.instagram_media) { parsed.instagram_media = []; updated = true; }
    if (!parsed.automation_executions) { parsed.automation_executions = []; updated = true; }

    parsed.system_audit_logs.forEach((log, idx) => {
      if (!log.id) {
        log.id = `log_${Date.now()}_${idx}_${crypto.randomBytes(4).toString("hex")}`;
        updated = true;
      }
    });

    if (Array.isArray(parsed.organization_members)) {
      parsed.organization_members.forEach((m) => {
        if (typeof m.role === "object") {
          m.role = sanitizeRole(m.role);
          updated = true;
        }
      });
    }

    if (Array.isArray(parsed.invitations)) {
      parsed.invitations.forEach((inv) => {
        if (typeof inv.role === "object") {
          inv.role = sanitizeRole(inv.role);
          updated = true;
        }
      });
    }

    if (updated) {
      fs.writeFileSync(FALLBACK_DB_FILE, JSON.stringify(parsed, null, 2), "utf8");
    }
    return parsed;
  } catch {
    return {
      users: [],
      organizations: [],
      organization_members: [],
      invitations: [],
      sessions: [],
      auth_tokens: [],
      system_audit_logs: [],
    };
  }
}

function saveFallbackData(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(FALLBACK_DB_FILE, JSON.stringify(data, null, 2), "utf8");
}

export const db = {
  getPool,
  isPostgres() {
    return Boolean(process.env.DATABASE_URL);
  },

  async query(text, params = []) {
    const pool = getPool();
    if (pool) {
      return pool.query(text, params);
    }
    throw new Error("Direct SQL query is only available when DATABASE_URL is configured.");
  },

  // -------------------------------------------------------------
  // Users Repository
  // -------------------------------------------------------------
  async findUserByEmail(email) {
    const normalized = email.toLowerCase().trim();
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1", [normalized]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.users.find((u) => u.email.toLowerCase() === normalized) || null;
  },

  async findUserById(id) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM users WHERE id = $1 LIMIT 1", [id]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.users.find((u) => u.id === id) || null;
  },

  async createUser({
    id,
    name,
    email,
    passwordHash,
    status = "active",
    isSuperAdmin = false,
    platformRole = "customer",
    authProvider = "local",
    emailVerifiedAt = null,
  }) {
    const now = new Date().toISOString();
    const normalized = email.toLowerCase().trim();
    const isSuperAdminEmail = Boolean(
      process.env.SUPER_ADMIN_EMAIL &&
      normalized === process.env.SUPER_ADMIN_EMAIL.toLowerCase().trim()
    );
    const resolvedIsSuperAdmin = Boolean(isSuperAdmin || isSuperAdminEmail);
    const resolvedPlatformRole = resolvedIsSuperAdmin ? "super_admin" : (platformRole || "customer");
    const resolvedStatus = status || "active";
    const resolvedAuthProvider = authProvider || "local";

    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO users (id, name, email, password_hash, status, is_super_admin, platform_role, auth_provider, email_verified_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [id, name, normalized, passwordHash, resolvedStatus, resolvedIsSuperAdmin, resolvedPlatformRole, resolvedAuthProvider, emailVerifiedAt, now, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const user = {
      id,
      name,
      email: normalized,
      password_hash: passwordHash,
      email_verified_at: emailVerifiedAt,
      status: resolvedStatus,
      is_super_admin: resolvedIsSuperAdmin,
      platform_role: resolvedPlatformRole,
      auth_provider: resolvedAuthProvider,
      created_at: now,
      updated_at: now,
    };
    data.users.push(user);
    saveFallbackData(data);
    return user;
  },

  /**
   * Atomically registers a new user, creates their initial organization workspace,
   * and associates them as the Owner in a single database transaction.
   * If an invitation is provided, joins the invited organization instead.
   * Ensures that on any failure, all modifications are rolled back completely.
   */
  async registerUserWithOrganization({
    userId,
    name,
    email,
    passwordHash,
    organizationName,
    invitationToken = null,
    status = "active",
    authProvider = "local",
    emailVerifiedAt = null,
  }) {
    const now = new Date().toISOString();
    const normalized = email.toLowerCase().trim();
    const isSuperAdminEmail = Boolean(
      process.env.SUPER_ADMIN_EMAIL &&
      normalized === process.env.SUPER_ADMIN_EMAIL.toLowerCase().trim()
    );
    const resolvedIsSuperAdmin = isSuperAdminEmail;
    const resolvedPlatformRole = isSuperAdminEmail ? "super_admin" : "customer";
    const resolvedStatus = status || "active";
    const resolvedAuthProvider = authProvider || "local";

    const pool = getPool();
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        // 1. Check existing user by email
        const userCheck = await client.query(
          "SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1",
          [normalized]
        );
        if (userCheck.rows.length > 0) {
          throw new Error("An account with this email address already exists.");
        }

        // 2. Insert user
        const userRes = await client.query(
          `INSERT INTO users (id, name, email, password_hash, status, is_super_admin, platform_role, auth_provider, email_verified_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING *`,
          [
            userId,
            name,
            normalized,
            passwordHash,
            resolvedStatus,
            resolvedIsSuperAdmin,
            resolvedPlatformRole,
            resolvedAuthProvider,
            emailVerifiedAt,
            now,
            now,
          ]
        );
        const createdUser = userRes.rows[0];

        let activeOrgId = null;
        let memberRole = "owner";

        // 3. Check invitation or create workspace
        if (invitationToken) {
          const tokenHash = crypto.createHash("sha256").update(invitationToken).digest("hex");
          const inviteRes = await client.query(
            "SELECT * FROM invitations WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > CURRENT_TIMESTAMP LIMIT 1",
            [tokenHash]
          );
          if (inviteRes.rows.length > 0) {
            const invite = inviteRes.rows[0];
            const memberId = `mem_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
            await client.query(
              `INSERT INTO organization_members (id, organization_id, user_id, role, joined_at, updated_at)
               VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
              [memberId, invite.organization_id, userId, invite.role]
            );
            await client.query(
              "UPDATE invitations SET accepted_at = CURRENT_TIMESTAMP WHERE id = $1",
              [invite.id]
            );
            activeOrgId = invite.organization_id;
            memberRole = invite.role;
          }
        }

        if (!activeOrgId) {
          const orgId = `org_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
          const cleanOrgName = (organizationName || `${name.trim()}'s Team`).trim();
          const baseSlug = cleanOrgName.toLowerCase().replace(/\s+/g, "-").replace(/[^\w-]+/g, "").substring(0, 40) || "workspace";
          const slug = `${baseSlug}-${crypto.randomBytes(3).toString("hex")}`;

          await client.query(
            `INSERT INTO organizations (id, name, slug, status, settings, created_at, updated_at)
             VALUES ($1, $2, $3, 'active', '{}'::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [orgId, cleanOrgName, slug]
          );

          const memberId = `mem_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
          await client.query(
            `INSERT INTO organization_members (id, organization_id, user_id, role, joined_at, updated_at)
             VALUES ($1, $2, $3, 'owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [memberId, orgId, userId]
          );

          activeOrgId = orgId;
          memberRole = "owner";
        }

        await client.query("COMMIT");

        return {
          user: createdUser,
          organizationId: activeOrgId,
          role: memberRole,
        };
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    // Fallback mode (for isolated tests)
    const data = getFallbackData();
    const existing = data.users.find((u) => u.email.toLowerCase() === normalized);
    if (existing) {
      throw new Error("An account with this email address already exists.");
    }
    const createdUser = {
      id: userId,
      name,
      email: normalized,
      password_hash: passwordHash,
      email_verified_at: emailVerifiedAt,
      status: resolvedStatus,
      is_super_admin: resolvedIsSuperAdmin,
      platform_role: resolvedPlatformRole,
      auth_provider: resolvedAuthProvider,
      created_at: now,
      updated_at: now,
    };
    data.users.push(createdUser);

    let activeOrgId = null;
    let memberRole = "owner";

    if (invitationToken) {
      const tokenHash = crypto.createHash("sha256").update(invitationToken).digest("hex");
      const invite = (data.invitations || []).find(
        (i) => i.token_hash === tokenHash && !i.accepted_at && new Date(i.expires_at) > new Date()
      );
      if (invite) {
        data.organization_members.push({
          id: `mem_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`,
          organization_id: invite.organization_id,
          user_id: userId,
          role: invite.role,
          joined_at: now,
          updated_at: now,
        });
        invite.accepted_at = now;
        activeOrgId = invite.organization_id;
        memberRole = invite.role;
      }
    }

    if (!activeOrgId) {
      const orgId = `org_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
      const cleanOrgName = (organizationName || `${name.trim()}'s Team`).trim();
      const baseSlug = cleanOrgName.toLowerCase().replace(/\s+/g, "-").replace(/[^\w-]+/g, "").substring(0, 40) || "workspace";
      const slug = `${baseSlug}-${crypto.randomBytes(3).toString("hex")}`;

      data.organizations.push({
        id: orgId,
        name: cleanOrgName,
        slug,
        status: "active",
        settings: {},
        created_at: now,
        updated_at: now,
      });

      data.organization_members.push({
        id: `mem_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`,
        organization_id: orgId,
        user_id: userId,
        role: "owner",
        joined_at: now,
        updated_at: now,
      });

      activeOrgId = orgId;
      memberRole = "owner";
    }

    saveFallbackData(data);

    return {
      user: createdUser,
      organizationId: activeOrgId,
      role: memberRole,
    };
  },

  async updateUserPassword(userId, newPasswordHash) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3", [
        newPasswordHash,
        now,
        userId,
      ]);
      return;
    }
    const data = getFallbackData();
    const user = data.users.find((u) => u.id === userId);
    if (user) {
      user.password_hash = newPasswordHash;
      user.updated_at = now;
      saveFallbackData(data);
    }
  },

  async markEmailVerified(userId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE users SET email_verified_at = $1, updated_at = $2 WHERE id = $3", [
        now,
        now,
        userId,
      ]);
      return;
    }
    const data = getFallbackData();
    const user = data.users.find((u) => u.id === userId);
    if (user) {
      user.email_verified_at = now;
      user.updated_at = now;
      saveFallbackData(data);
    }
  },

  // -------------------------------------------------------------
  // Organizations Repository
  // -------------------------------------------------------------
  async createOrganization({ id, name, slug }) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO organizations (id, name, slug, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [id, name, slug, now, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const org = { id, name, slug, created_at: now, updated_at: now };
    data.organizations.push(org);
    saveFallbackData(data);
    return org;
  },

  async findOrganizationById(id) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM organizations WHERE id = $1 LIMIT 1", [id]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.organizations.find((o) => o.id === id) || null;
  },

  async findOrganizationBySlug(slug) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM organizations WHERE slug = $1 LIMIT 1", [slug]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.organizations.find((o) => o.slug === slug) || null;
  },

  async updateOrganization(id, { name, slug }) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `UPDATE organizations SET name = $1, slug = $2, updated_at = $3 WHERE id = $4 RETURNING *`,
        [name, slug, now, id]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const org = data.organizations.find((o) => o.id === id);
    if (org) {
      org.name = name;
      org.slug = slug;
      org.updated_at = now;
      saveFallbackData(data);
    }
    return org;
  },

  // -------------------------------------------------------------
  // Organization Members Repository
  // -------------------------------------------------------------
  async addOrganizationMember({ id, organizationId, userId, role = "member" }) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO organization_members (id, organization_id, user_id, role, joined_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role
         RETURNING *`,
        [id, organizationId, userId, role, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const existingIndex = data.organization_members.findIndex(
      (m) => m.organization_id === organizationId && m.user_id === userId
    );
    const member = { id, organization_id: organizationId, user_id: userId, role, joined_at: now };
    if (existingIndex >= 0) {
      data.organization_members[existingIndex] = member;
    } else {
      data.organization_members.push(member);
    }
    saveFallbackData(data);
    return member;
  },

  async findMember(organizationId, userId) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "SELECT * FROM organization_members WHERE organization_id = $1 AND user_id = $2 LIMIT 1",
        [organizationId, userId]
      );
      if (!res.rows[0]) return null;
      return { ...res.rows[0], role: sanitizeRole(res.rows[0].role) };
    }
    const data = getFallbackData();
    const found = data.organization_members.find(
      (m) => m.organization_id === organizationId && m.user_id === userId
    );
    if (!found) return null;
    return { ...found, role: sanitizeRole(found.role) };
  },

  async listUserOrganizations(userId) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT o.*, m.role, m.joined_at
         FROM organizations o
         JOIN organization_members m ON o.id = m.organization_id
         WHERE m.user_id = $1
         ORDER BY o.name ASC`,
        [userId]
      );
      return res.rows.map((r) => ({ ...r, role: sanitizeRole(r.role) }));
    }
    const data = getFallbackData();
    const memberships = data.organization_members.filter((m) => m.user_id === userId);
    return memberships
      .map((m) => {
        const org = data.organizations.find((o) => o.id === m.organization_id);
        if (!org) return null;
        return {
          ...org,
          role: sanitizeRole(m.role),
          joined_at: m.joined_at,
        };
      })
      .filter(Boolean);
  },

  async listOrganizationMembers(organizationId) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT m.id as membership_id, m.role, m.joined_at, u.id as user_id, u.name, u.email
         FROM organization_members m
         JOIN users u ON m.user_id = u.id
         WHERE m.organization_id = $1
         ORDER BY m.joined_at ASC`,
        [organizationId]
      );
      return res.rows.map((r) => ({ ...r, role: sanitizeRole(r.role) }));
    }
    const data = getFallbackData();
    const members = data.organization_members.filter((m) => m.organization_id === organizationId);
    return members
      .map((m) => {
        const u = data.users.find((user) => user.id === m.user_id);
        if (!u) return null;
        return {
          membership_id: m.id,
          role: sanitizeRole(m.role),
          joined_at: m.joined_at,
          user_id: u.id,
          name: u.name,
          email: u.email,
        };
      })
      .filter(Boolean);
  },

  async listOrganizationsForUsers(userIds = []) {
    const cleanIds = Array.from(new Set((userIds || []).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT m.user_id, o.*, m.role, m.joined_at
         FROM organizations o
         JOIN organization_members m ON o.id = m.organization_id
         WHERE m.user_id = ANY($1)
         ORDER BY o.name ASC`,
        [cleanIds]
      );
      return res.rows.map((r) => ({ ...r, role: sanitizeRole(r.role) }));
    }
    const data = getFallbackData();
    const idSet = new Set(cleanIds);
    return (data.organization_members || [])
      .filter((m) => idSet.has(m.user_id))
      .map((m) => {
        const org = (data.organizations || []).find((o) => o.id === m.organization_id);
        if (!org) return null;
        return { ...org, user_id: m.user_id, role: sanitizeRole(m.role), joined_at: m.joined_at };
      })
      .filter(Boolean);
  },

  async listMembersForOrganizations(orgIds = []) {
    const cleanIds = Array.from(new Set((orgIds || []).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT m.organization_id, m.id as membership_id, m.role, m.joined_at, u.id as user_id, u.name, u.email
         FROM organization_members m
         JOIN users u ON m.user_id = u.id
         WHERE m.organization_id = ANY($1)
         ORDER BY m.joined_at ASC`,
        [cleanIds]
      );
      return res.rows.map((r) => ({ ...r, role: sanitizeRole(r.role) }));
    }
    const data = getFallbackData();
    const idSet = new Set(cleanIds);
    return (data.organization_members || [])
      .filter((m) => idSet.has(m.organization_id))
      .map((m) => {
        const u = (data.users || []).find((user) => user.id === m.user_id);
        if (!u) return null;
        return {
          organization_id: m.organization_id,
          membership_id: m.id,
          role: sanitizeRole(m.role),
          joined_at: m.joined_at,
          user_id: u.id,
          name: u.name,
          email: u.email,
        };
      })
      .filter(Boolean);
  },

  async listAutomationCountsByOrganizations(orgIds = []) {
    const cleanIds = Array.from(new Set((orgIds || []).filter(Boolean)));
    const counts = new Map();
    if (cleanIds.length === 0) return counts;
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT organization_id, COUNT(*)::int AS total
         FROM automations
         WHERE organization_id = ANY($1)
         GROUP BY organization_id`,
        [cleanIds]
      );
      for (const r of res.rows) {
        counts.set(r.organization_id, Number(r.total) || 0);
      }
      return counts;
    }
    const data = getFallbackData();
    const idSet = new Set(cleanIds);
    for (const a of data.automations || []) {
      if (idSet.has(a.organization_id)) {
        counts.set(a.organization_id, (counts.get(a.organization_id) || 0) + 1);
      }
    }
    return counts;
  },

  async updateMemberRole(organizationId, userId, newRole) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `UPDATE organization_members SET role = $1 WHERE organization_id = $2 AND user_id = $3 RETURNING *`,
        [newRole, organizationId, userId]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const member = data.organization_members.find(
      (m) => m.organization_id === organizationId && m.user_id === userId
    );
    if (member) {
      member.role = newRole;
      saveFallbackData(data);
    }
    return member;
  },

  async removeMember(organizationId, userId) {
    const pool = getPool();
    if (pool) {
      await pool.query("DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2", [
        organizationId,
        userId,
      ]);
      return;
    }
    const data = getFallbackData();
    data.organization_members = data.organization_members.filter(
      (m) => !(m.organization_id === organizationId && m.user_id === userId)
    );
    saveFallbackData(data);
  },

  // -------------------------------------------------------------
  // Invitations Repository
  // -------------------------------------------------------------
  async createInvitation({ id, organizationId, email, role, tokenHash, expiresAt, invitedBy }) {
    const now = new Date().toISOString();
    const normalized = email.toLowerCase().trim();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO invitations (id, organization_id, email, role, token_hash, expires_at, invited_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [id, organizationId, normalized, role, tokenHash, expiresAt, invitedBy, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const invite = {
      id,
      organization_id: organizationId,
      email: normalized,
      role,
      token_hash: tokenHash,
      expires_at: expiresAt,
      accepted_at: null,
      invited_by: invitedBy,
      created_at: now,
    };
    data.invitations.push(invite);
    saveFallbackData(data);
    return invite;
  },

  async findInvitationByTokenHash(tokenHash) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM invitations WHERE token_hash = $1 LIMIT 1", [tokenHash]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.invitations.find((i) => i.token_hash === tokenHash) || null;
  },

  async listPendingInvitations(organizationId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT i.*, u.name as invited_by_name
         FROM invitations i
         JOIN users u ON i.invited_by = u.id
         WHERE i.organization_id = $1 AND i.accepted_at IS NULL AND i.expires_at > $2
         ORDER BY i.created_at DESC`,
        [organizationId, now]
      );
      return res.rows;
    }
    const data = getFallbackData();
    return data.invitations
      .filter((i) => i.organization_id === organizationId && !i.accepted_at && i.expires_at > now)
      .map((i) => {
        const u = data.users.find((user) => user.id === i.invited_by);
        return {
          ...i,
          invited_by_name: u?.name || "Unknown",
        };
      });
  },

  async markInvitationAccepted(invitationId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE invitations SET accepted_at = $1 WHERE id = $2", [now, invitationId]);
      return;
    }
    const data = getFallbackData();
    const inv = data.invitations.find((i) => i.id === invitationId);
    if (inv) {
      inv.accepted_at = now;
      saveFallbackData(data);
    }
  },

  async cancelInvitation(organizationId, invitationId) {
    const pool = getPool();
    if (pool) {
      await pool.query("DELETE FROM invitations WHERE id = $1 AND organization_id = $2", [
        invitationId,
        organizationId,
      ]);
      return;
    }
    const data = getFallbackData();
    data.invitations = data.invitations.filter(
      (i) => !(i.id === invitationId && i.organization_id === organizationId)
    );
    saveFallbackData(data);
  },

  // -------------------------------------------------------------
  // Sessions Repository
  // -------------------------------------------------------------
  async createSession({ id, userId, activeOrganizationId, refreshTokenHash, expiresAt, userAgent, ipAddress }) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO sessions (id, user_id, active_organization_id, refresh_token_hash, expires_at, user_agent, ip_address, created_at, last_used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [id, userId, activeOrganizationId, refreshTokenHash, expiresAt, userAgent, ipAddress, now, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const session = {
      id,
      user_id: userId,
      active_organization_id: activeOrganizationId,
      refresh_token_hash: refreshTokenHash,
      expires_at: expiresAt,
      revoked_at: null,
      user_agent: userAgent,
      ip_address: ipAddress,
      created_at: now,
      last_used_at: now,
    };
    data.sessions.push(session);
    saveFallbackData(data);
    return session;
  },

  async findSessionByRefreshTokenHash(refreshTokenHash) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "SELECT * FROM sessions WHERE refresh_token_hash = $1 LIMIT 1",
        [refreshTokenHash]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.sessions.find((s) => s.refresh_token_hash === refreshTokenHash) || null;
  },

  async findSessionById(id) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM sessions WHERE id = $1 LIMIT 1", [id]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return data.sessions.find((s) => s.id === id) || null;
  },

  async updateSessionRefreshToken(sessionId, newRefreshTokenHash, newExpiresAt) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `UPDATE sessions SET refresh_token_hash = $1, expires_at = $2, last_used_at = $3 WHERE id = $4 RETURNING *`,
        [newRefreshTokenHash, newExpiresAt, now, sessionId]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const session = data.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.refresh_token_hash = newRefreshTokenHash;
      session.expires_at = newExpiresAt;
      session.last_used_at = now;
      saveFallbackData(data);
    }
    return session;
  },

  async updateSessionActiveOrganization(sessionId, organizationId) {
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE sessions SET active_organization_id = $1 WHERE id = $2", [
        organizationId,
        sessionId,
      ]);
      return;
    }
    const data = getFallbackData();
    const session = data.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.active_organization_id = organizationId;
      saveFallbackData(data);
    }
  },

  async revokeSession(sessionId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE sessions SET revoked_at = $1 WHERE id = $2", [now, sessionId]);
      return;
    }
    const data = getFallbackData();
    const session = data.sessions.find((s) => s.id === sessionId);
    if (session) {
      session.revoked_at = now;
      saveFallbackData(data);
    }
  },

  async revokeAllUserSessions(userId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL", [
        now,
        userId,
      ]);
      return;
    }
    const data = getFallbackData();
    for (const session of data.sessions) {
      if (session.user_id === userId && !session.revoked_at) {
        session.revoked_at = now;
      }
    }
    saveFallbackData(data);
  },

  // -------------------------------------------------------------
  // Auth Tokens Repository (Password Reset & Verification)
  // -------------------------------------------------------------
  async createAuthToken({ id, userId, type, tokenHash, expiresAt }) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO auth_tokens (id, user_id, type, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [id, userId, type, tokenHash, expiresAt, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    const token = {
      id,
      user_id: userId,
      type,
      token_hash: tokenHash,
      expires_at: expiresAt,
      used_at: null,
      created_at: now,
    };
    data.auth_tokens.push(token);
    saveFallbackData(data);
    return token;
  },

  async findAuthToken(tokenHash, type) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "SELECT * FROM auth_tokens WHERE token_hash = $1 AND type = $2 LIMIT 1",
        [tokenHash, type]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    return (
      data.auth_tokens.find((t) => t.token_hash === tokenHash && t.type === type) || null
    );
  },

  async markAuthTokenUsed(id) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE auth_tokens SET used_at = $1 WHERE id = $2", [now, id]);
      return;
    }
    const data = getFallbackData();
    const tok = data.auth_tokens.find((t) => t.id === id);
    if (tok) {
      tok.used_at = now;
      saveFallbackData(data);
    }
  },

  // -------------------------------------------------------------
  // Super Admin & System Management
  // -------------------------------------------------------------
  async makeSuperAdmin(identifier) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `UPDATE users
         SET is_super_admin = true, platform_role = 'super_admin', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 OR LOWER(email) = LOWER($1)
         RETURNING *`,
        [identifier]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const user = data.users.find(
      (u) => u.id === identifier || u.email.toLowerCase() === identifier.toLowerCase()
    );
    if (user) {
      user.is_super_admin = true;
      user.platform_role = "super_admin";
      user.updated_at = new Date().toISOString();
      saveFallbackData(data);
      return user;
    }
    return null;
  },

  async setCustomerStatus(userId, status) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "UPDATE users SET status = $1, updated_at = $2 WHERE id = $3 RETURNING *",
        [status, now, userId]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const user = data.users.find((u) => u.id === userId);
    if (user) {
      user.status = status;
      user.updated_at = now;
      saveFallbackData(data);
      return user;
    }
    return null;
  },

  async setOrganizationStatus(orgId, status) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "UPDATE organizations SET status = $1, updated_at = $2 WHERE id = $3 RETURNING *",
        [status, now, orgId]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const org = data.organizations.find((o) => o.id === orgId);
    if (org) {
      org.status = status;
      org.updated_at = now;
      saveFallbackData(data);
      return org;
    }
    return null;
  },

  async recordAuditLog({ id, actorId, performedBy, actorEmail, action, targetType, targetId, details, ipAddress }) {
    const logId = id || `log_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
    const resolvedActorId = actorId || performedBy || null;
    const resolvedActorEmail =
      actorEmail ||
      (details && typeof details === "object" ? details.email : null) ||
      "system@rawreply.io";
    const now = new Date().toISOString();
    const pool = getPool();
    const detailsStr = typeof details === "object" ? JSON.stringify(details) : details || null;
    if (pool) {
      const res = await pool.query(
        `INSERT INTO system_audit_logs (id, actor_id, actor_email, action, target_type, target_id, details, ip_address, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [logId, resolvedActorId, resolvedActorEmail, action, targetType, targetId, detailsStr, ipAddress, now]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    if (!data.system_audit_logs) data.system_audit_logs = [];
    const log = {
      id: logId,
      actor_id: resolvedActorId,
      actor_email: resolvedActorEmail,
      action,
      target_type: targetType,
      target_id: targetId,
      details: detailsStr,
      ip_address: ipAddress,
      created_at: now,
    };
    data.system_audit_logs.unshift(log); // Prepend so newest is first
    saveFallbackData(data);
    return log;
  },

  async listAuditLogs({ limit = 20, offset = 0, action = "", search = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT * FROM system_audit_logs WHERE 1=1";
      const params = [];
      if (action) {
        params.push(action);
        query += ` AND action = $${params.length}`;
      }
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(actor_email) LIKE $${params.length} OR LOWER(target_id) LIKE $${params.length} OR LOWER(details) LIKE $${params.length})`;
      }
      params.push(limit);
      query += ` ORDER BY created_at DESC LIMIT $${params.length}`;
      params.push(offset);
      query += ` OFFSET $${params.length}`;
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let logs = (data.system_audit_logs || []).slice();
    if (action) {
      logs = logs.filter((l) => l.action === action);
    }
    if (search) {
      const term = search.toLowerCase();
      logs = logs.filter(
        (l) =>
          l.actor_email?.toLowerCase().includes(term) ||
          l.target_id?.toLowerCase().includes(term) ||
          l.details?.toLowerCase().includes(term)
      );
    }
    return logs.slice(offset, offset + limit);
  },

  async countAuditLogs({ action = "", search = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT COUNT(*) as count FROM system_audit_logs WHERE 1=1";
      const params = [];
      if (action) {
        params.push(action);
        query += ` AND action = $${params.length}`;
      }
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(actor_email) LIKE $${params.length} OR LOWER(target_id) LIKE $${params.length} OR LOWER(details) LIKE $${params.length})`;
      }
      const res = await pool.query(query, params);
      return parseInt(res.rows[0].count, 10);
    }
    const data = getFallbackData();
    let logs = (data.system_audit_logs || []).slice();
    if (action) {
      logs = logs.filter((l) => l.action === action);
    }
    if (search) {
      const term = search.toLowerCase();
      logs = logs.filter(
        (l) =>
          l.actor_email?.toLowerCase().includes(term) ||
          l.target_id?.toLowerCase().includes(term) ||
          l.details?.toLowerCase().includes(term)
      );
    }
    return logs.length;
  },

  async listAllCustomers({ search = "", status = "", filter = "", limit = 20, offset = 0 } = {}) {
    const pool = getPool();
    if (pool) {
      let query = `
        SELECT u.id, u.name, u.email, u.status, u.is_super_admin, u.platform_role, u.created_at,
               u.auth_provider, u.email_verified_at, u.last_login_at,
               m.role as organization_role, o.id as organization_id, o.name as organization_name
        FROM users u
        LEFT JOIN organization_members m ON u.id = m.user_id
        LEFT JOIN organizations o ON m.organization_id = o.id
        WHERE u.is_super_admin = false
      `;
      const params = [];
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(u.name) LIKE $${params.length} OR LOWER(u.email) LIKE $${params.length})`;
      }
      if (status) {
        params.push(status);
        query += ` AND u.status = $${params.length}`;
      }
      if (filter === "google") {
        query += ` AND u.auth_provider = 'google'`;
      } else if (filter === "email_otp") {
        query += ` AND (u.auth_provider = 'email_otp' OR u.auth_provider = 'email' OR u.auth_provider IS NULL)`;
      } else if (filter === "verified") {
        query += ` AND u.email_verified_at IS NOT NULL`;
      }
      params.push(limit);
      query += ` ORDER BY u.created_at DESC LIMIT $${params.length}`;
      params.push(offset);
      query += ` OFFSET $${params.length}`;
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let users = data.users.filter((u) => !u.is_super_admin);
    if (search) {
      const term = search.toLowerCase();
      users = users.filter((u) => u.name?.toLowerCase().includes(term) || u.email?.toLowerCase().includes(term));
    }
    if (status) {
      users = users.filter((u) => u.status === status);
    }
    if (filter === "google") {
      users = users.filter((u) => u.auth_provider === "google");
    } else if (filter === "email_otp") {
      users = users.filter((u) => u.auth_provider === "email_otp" || u.auth_provider === "email" || !u.auth_provider);
    } else if (filter === "verified") {
      users = users.filter((u) => Boolean(u.email_verified_at) || u.auth_provider === "google");
    }
    users.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const page = users.slice(offset, offset + limit);
    return page.map((u) => {
      const member = data.organization_members.find((m) => m.user_id === u.id);
      const org = member ? data.organizations.find((o) => o.id === member.organization_id) : null;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        status: u.status,
        auth_provider: u.auth_provider || "email_otp",
        email_verified_at: u.email_verified_at || (u.auth_provider === "google" ? u.created_at : null),
        last_login_at: u.last_login_at || null,
        is_super_admin: false,
        platform_role: u.platform_role || "customer",
        created_at: u.created_at,
        organization_role: member?.role || null,
        organization_id: org?.id || null,
        organization_name: org?.name || null,
      };
    });
  },

  async countAllCustomers({ search = "", status = "", filter = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT COUNT(*) as count FROM users WHERE is_super_admin = false";
      const params = [];
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(name) LIKE $${params.length} OR LOWER(email) LIKE $${params.length})`;
      }
      if (status) {
        params.push(status);
        query += ` AND status = $${params.length}`;
      }
      if (filter === "google") {
        query += ` AND auth_provider = 'google'`;
      } else if (filter === "email_otp") {
        query += ` AND (auth_provider = 'email_otp' OR auth_provider = 'email' OR auth_provider IS NULL)`;
      } else if (filter === "verified") {
        query += ` AND email_verified_at IS NOT NULL`;
      }
      const res = await pool.query(query, params);
      return parseInt(res.rows[0].count, 10);
    }
    const data = getFallbackData();
    let users = data.users.filter((u) => !u.is_super_admin);
    if (search) {
      const term = search.toLowerCase();
      users = users.filter((u) => u.name?.toLowerCase().includes(term) || u.email?.toLowerCase().includes(term));
    }
    if (status) {
      users = users.filter((u) => u.status === status);
    }
    if (filter === "google") {
      users = users.filter((u) => u.auth_provider === "google");
    } else if (filter === "email_otp") {
      users = users.filter((u) => u.auth_provider === "email_otp" || u.auth_provider === "email" || !u.auth_provider);
    } else if (filter === "verified") {
      users = users.filter((u) => Boolean(u.email_verified_at) || u.auth_provider === "google");
    }
    return users.length;
  },

  async listAllOrganizations({ search = "", status = "", limit = 20, offset = 0 } = {}) {
    const pool = getPool();
    if (pool) {
      let query = `
        SELECT o.id, o.name, o.slug, o.status, o.created_at,
               u.id as owner_id, u.name as owner_name, u.email as owner_email,
               COUNT(DISTINCT m.user_id) as member_count
        FROM organizations o
        LEFT JOIN organization_members m_owner ON o.id = m_owner.organization_id AND m_owner.role = 'owner'
        LEFT JOIN users u ON m_owner.user_id = u.id
        LEFT JOIN organization_members m ON o.id = m.organization_id
        WHERE 1=1
      `;
      const params = [];
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(o.name) LIKE $${params.length} OR LOWER(o.slug) LIKE $${params.length})`;
      }
      if (status) {
        params.push(status);
        query += ` AND o.status = $${params.length}`;
      }
      query += ` GROUP BY o.id, u.id, u.name, u.email ORDER BY o.created_at DESC`;
      params.push(limit);
      query += ` LIMIT $${params.length}`;
      params.push(offset);
      query += ` OFFSET $${params.length}`;
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let orgs = data.organizations.slice();
    if (search) {
      const term = search.toLowerCase();
      orgs = orgs.filter((o) => o.name.toLowerCase().includes(term) || o.slug.toLowerCase().includes(term));
    }
    if (status) {
      orgs = orgs.filter((o) => (o.status || "active") === status);
    }
    orgs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const page = orgs.slice(offset, offset + limit);
    return page.map((o) => {
      const members = data.organization_members.filter((m) => m.organization_id === o.id);
      const ownerMember = members.find((m) => m.role === "owner");
      const ownerUser = ownerMember ? data.users.find((u) => u.id === ownerMember.user_id) : null;
      return {
        id: o.id,
        name: o.name,
        slug: o.slug,
        status: o.status || "active",
        created_at: o.created_at,
        owner_id: ownerUser?.id || null,
        owner_name: ownerUser?.name || "Unassigned",
        owner_email: ownerUser?.email || "Unknown",
        member_count: members.length,
      };
    });
  },

  async countAllOrganizations({ search = "", status = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT COUNT(*) as count FROM organizations WHERE 1=1";
      const params = [];
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(name) LIKE $${params.length} OR LOWER(slug) LIKE $${params.length})`;
      }
      if (status) {
        params.push(status);
        query += ` AND status = $${params.length}`;
      }
      const res = await pool.query(query, params);
      return parseInt(res.rows[0].count, 10);
    }
    const data = getFallbackData();
    let orgs = data.organizations.slice();
    if (search) {
      const term = search.toLowerCase();
      orgs = orgs.filter((o) => o.name.toLowerCase().includes(term) || o.slug.toLowerCase().includes(term));
    }
    if (status) {
      orgs = orgs.filter((o) => (o.status || "active") === status);
    }
    return orgs.length;
  },

  // -------------------------------------------------------------
  // Authentication & Login Event Monitoring Repository
  // -------------------------------------------------------------
  async updateUserLastLogin(userId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query("UPDATE users SET last_login_at = $1 WHERE id = $2", [now, userId]);
      return;
    }
    const data = getFallbackData();
    const user = data.users.find((u) => u.id === userId);
    if (user) {
      user.last_login_at = now;
      saveFallbackData(data);
    }
  },

  async recordLoginEvent({
    id,
    userId,
    organizationId,
    email,
    eventType,
    status = "success",
    safeErrorCode,
    safeErrorDescription,
    ipAddress,
    userAgent,
    requestId,
  }) {
    const eventId = id || `login_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO login_events (id, user_id, organization_id, email, event_type, status, safe_error_code, safe_error_description, ip_address, user_agent, request_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          eventId,
          userId || null,
          organizationId || null,
          (email || "unknown").toLowerCase().trim(),
          eventType,
          status,
          safeErrorCode || null,
          safeErrorDescription || null,
          ipAddress || null,
          userAgent || null,
          requestId || null,
          now,
        ]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    if (!data.login_events) data.login_events = [];
    const event = {
      id: eventId,
      user_id: userId || null,
      organization_id: organizationId || null,
      email: (email || "unknown").toLowerCase().trim(),
      event_type: eventType,
      status,
      safe_error_code: safeErrorCode || null,
      safe_error_description: safeErrorDescription || null,
      ip_address: ipAddress || null,
      user_agent: userAgent || null,
      request_id: requestId || null,
      created_at: now,
    };
    data.login_events.unshift(event);
    saveFallbackData(data);
    return event;
  },

  async listLoginEvents({ userId, organizationId, email, eventType, status, limit = 50, offset = 0 } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT * FROM login_events WHERE 1=1";
      const params = [];
      if (userId) {
        params.push(userId);
        query += ` AND user_id = $${params.length}`;
      }
      if (organizationId) {
        params.push(organizationId);
        query += ` AND organization_id = $${params.length}`;
      }
      if (email) {
        params.push(email.toLowerCase().trim());
        query += ` AND LOWER(email) = $${params.length}`;
      }
      if (eventType) {
        params.push(eventType);
        query += ` AND event_type = $${params.length}`;
      }
      if (status) {
        params.push(status);
        query += ` AND status = $${params.length}`;
      }
      params.push(limit);
      query += ` ORDER BY created_at DESC LIMIT $${params.length}`;
      params.push(offset);
      query += ` OFFSET $${params.length}`;
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let events = (data.login_events || []).slice();
    if (userId) events = events.filter((e) => e.user_id === userId);
    if (organizationId) events = events.filter((e) => e.organization_id === organizationId);
    if (email) events = events.filter((e) => e.email?.toLowerCase() === email.toLowerCase().trim());
    if (eventType) events = events.filter((e) => e.event_type === eventType);
    if (status) events = events.filter((e) => e.status === status);
    return events.slice(offset, offset + limit);
  },

  async countLoginEvents({ userId, organizationId, email, eventType, status } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT COUNT(*) as count FROM login_events WHERE 1=1";
      const params = [];
      if (userId) {
        params.push(userId);
        query += ` AND user_id = $${params.length}`;
      }
      if (organizationId) {
        params.push(organizationId);
        query += ` AND organization_id = $${params.length}`;
      }
      if (email) {
        params.push(email.toLowerCase().trim());
        query += ` AND LOWER(email) = $${params.length}`;
      }
      if (eventType) {
        params.push(eventType);
        query += ` AND event_type = $${params.length}`;
      }
      if (status) {
        params.push(status);
        query += ` AND status = $${params.length}`;
      }
      const res = await pool.query(query, params);
      return parseInt(res.rows[0].count, 10);
    }
    const data = getFallbackData();
    let events = (data.login_events || []).slice();
    if (userId) events = events.filter((e) => e.user_id === userId);
    if (organizationId) events = events.filter((e) => e.organization_id === organizationId);
    if (email) events = events.filter((e) => e.email?.toLowerCase() === email.toLowerCase().trim());
    if (eventType) events = events.filter((e) => e.event_type === eventType);
    if (status) events = events.filter((e) => e.status === status);
    return events.length;
  },

  // -------------------------------------------------------------
  // Centralized System Error Monitoring Repository
  // -------------------------------------------------------------
  async recordSystemError({
    id,
    fingerprint,
    severity = "error",
    category = "api",
    customerId,
    organizationId,
    endpoint,
    safeMessage,
    stackTrace,
    requestId,
  }) {
    const errorId = id || `err_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const existing = await pool.query(
        "SELECT id, occurrence_count FROM system_errors WHERE fingerprint = $1 AND resolved = false LIMIT 1",
        [fingerprint]
      );
      if (existing.rows[0]) {
        const res = await pool.query(
          `UPDATE system_errors
           SET occurrence_count = occurrence_count + 1, last_seen_at = $1, stack_trace = COALESCE($2, stack_trace)
           WHERE id = $3
           RETURNING *`,
          [now, stackTrace, existing.rows[0].id]
        );
        return res.rows[0];
      }
      const res = await pool.query(
        `INSERT INTO system_errors (id, fingerprint, severity, category, customer_id, organization_id, endpoint, safe_message, stack_trace, request_id, resolved, occurrence_count, first_seen_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false, 1, $11, $11)
         RETURNING *`,
        [
          errorId,
          fingerprint,
          severity,
          category,
          customerId || null,
          organizationId || null,
          endpoint || null,
          safeMessage,
          stackTrace || null,
          requestId || null,
          now,
        ]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    if (!data.system_errors) data.system_errors = [];
    const existing = data.system_errors.find((e) => e.fingerprint === fingerprint && !e.resolved);
    if (existing) {
      existing.occurrence_count = (existing.occurrence_count || 1) + 1;
      existing.last_seen_at = now;
      if (stackTrace) existing.stack_trace = stackTrace;
      saveFallbackData(data);
      return existing;
    }
    const record = {
      id: errorId,
      fingerprint,
      severity,
      category,
      customer_id: customerId || null,
      organization_id: organizationId || null,
      endpoint: endpoint || null,
      safe_message: safeMessage,
      stack_trace: stackTrace || null,
      request_id: requestId || null,
      resolved: false,
      resolved_at: null,
      resolved_by: null,
      occurrence_count: 1,
      first_seen_at: now,
      last_seen_at: now,
    };
    data.system_errors.unshift(record);
    saveFallbackData(data);
    return record;
  },

  async listSystemErrors({ customerId, organizationId, category, severity, resolved, search, limit = 50, offset = 0 } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT * FROM system_errors WHERE 1=1";
      const params = [];
      if (customerId) {
        params.push(customerId);
        query += ` AND customer_id = $${params.length}`;
      }
      if (organizationId) {
        params.push(organizationId);
        query += ` AND organization_id = $${params.length}`;
      }
      if (category) {
        params.push(category);
        query += ` AND category = $${params.length}`;
      }
      if (severity) {
        params.push(severity);
        query += ` AND severity = $${params.length}`;
      }
      if (typeof resolved === "boolean") {
        params.push(resolved);
        query += ` AND resolved = $${params.length}`;
      }
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(safe_message) LIKE $${params.length} OR LOWER(endpoint) LIKE $${params.length})`;
      }
      params.push(limit);
      query += ` ORDER BY last_seen_at DESC LIMIT $${params.length}`;
      params.push(offset);
      query += ` OFFSET $${params.length}`;
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let errors = (data.system_errors || []).slice();
    if (customerId) errors = errors.filter((e) => e.customer_id === customerId);
    if (organizationId) errors = errors.filter((e) => e.organization_id === organizationId);
    if (category) errors = errors.filter((e) => e.category === category);
    if (severity) errors = errors.filter((e) => e.severity === severity);
    if (typeof resolved === "boolean") errors = errors.filter((e) => e.resolved === resolved);
    if (search) {
      const term = search.toLowerCase();
      errors = errors.filter((e) => e.safe_message?.toLowerCase().includes(term) || e.endpoint?.toLowerCase().includes(term));
    }
    return errors.slice(offset, offset + limit);
  },

  async countSystemErrors({ customerId, organizationId, category, severity, resolved, search } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT COUNT(*) as count FROM system_errors WHERE 1=1";
      const params = [];
      if (customerId) {
        params.push(customerId);
        query += ` AND customer_id = $${params.length}`;
      }
      if (organizationId) {
        params.push(organizationId);
        query += ` AND organization_id = $${params.length}`;
      }
      if (category) {
        params.push(category);
        query += ` AND category = $${params.length}`;
      }
      if (severity) {
        params.push(severity);
        query += ` AND severity = $${params.length}`;
      }
      if (typeof resolved === "boolean") {
        params.push(resolved);
        query += ` AND resolved = $${params.length}`;
      }
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        query += ` AND (LOWER(safe_message) LIKE $${params.length} OR LOWER(endpoint) LIKE $${params.length})`;
      }
      const res = await pool.query(query, params);
      return parseInt(res.rows[0].count, 10);
    }
    const data = getFallbackData();
    let errors = (data.system_errors || []).slice();
    if (customerId) errors = errors.filter((e) => e.customer_id === customerId);
    if (organizationId) errors = errors.filter((e) => e.organization_id === organizationId);
    if (category) errors = errors.filter((e) => e.category === category);
    if (severity) errors = errors.filter((e) => e.severity === severity);
    if (typeof resolved === "boolean") errors = errors.filter((e) => e.resolved === resolved);
    if (search) {
      const term = search.toLowerCase();
      errors = errors.filter((e) => e.safe_message?.toLowerCase().includes(term) || e.endpoint?.toLowerCase().includes(term));
    }
    return errors.length;
  },

  async resolveSystemError(errorId, resolvedBy) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "UPDATE system_errors SET resolved = true, resolved_at = $1, resolved_by = $2 WHERE id = $3 RETURNING *",
        [now, resolvedBy, errorId]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const err = (data.system_errors || []).find((e) => e.id === errorId);
    if (err) {
      err.resolved = true;
      err.resolved_at = now;
      err.resolved_by = resolvedBy;
      saveFallbackData(data);
      return err;
    }
    return null;
  },

  // -------------------------------------------------------------
  // Instagram Media Library Repository
  // -------------------------------------------------------------
  async saveInstagramMedia(arg1, arg2, arg3, arg4) {
    let mediaItems = [];
    let organizationId = null;
    let instagramAccountId = null;
    let platform = "instagram";

    if (arg1 && typeof arg1 === "object" && !Array.isArray(arg1) && arg1.organizationId) {
      organizationId = arg1.organizationId;
      instagramAccountId = arg1.instagramAccountId;
      mediaItems = arg1.mediaItems || [];
      platform = arg1.platform || "instagram";
    } else {
      mediaItems = Array.isArray(arg1) ? arg1 : (Array.isArray(arg3) ? arg3 : []);
      organizationId = Array.isArray(arg1) ? arg2 : arg1;
      instagramAccountId = Array.isArray(arg1) ? arg3 : arg2;
      platform = arg4 || "instagram";
    }

    if (!Array.isArray(mediaItems) || mediaItems.length === 0) return [];
    const pool = getPool();
    const now = new Date().toISOString();
    const effectivePlatform = platform || "instagram";

    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (organizationId) {
          await client.query(
            `INSERT INTO organizations (id, name, slug, created_at)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING`,
            [organizationId, "Default Workspace", `workspace-${organizationId}`, now]
          );
        }

        const ids = [];
        const orgIds = [];
        const igAccIds = [];
        const mediaIds = [];
        const mediaTypes = [];
        const captions = [];
        const thumbUrls = [];
        const mediaUrls = [];
        const permalinks = [];
        const publishedAts = [];
        const syncedAts = [];
        const platforms = [];
        const accIds = [];

        for (const item of mediaItems) {
          const mediaId = String(item.id || item.media_id || "");
          if (!mediaId) continue;
          ids.push(`med_${mediaId}`);
          orgIds.push(organizationId);
          igAccIds.push(instagramAccountId);
          mediaIds.push(mediaId);
          mediaTypes.push(item.mediaType || item.media_type || "IMAGE");
          captions.push(item.caption || null);
          thumbUrls.push(item.thumbnailUrl || item.thumbnail_url || item.mediaUrl || item.media_url || null);
          mediaUrls.push(item.mediaUrl || item.media_url || null);
          permalinks.push(item.permalink || null);
          publishedAts.push(item.publishedAt || item.timestamp || now);
          syncedAts.push(now);
          platforms.push(item.platform || effectivePlatform);
          accIds.push(instagramAccountId);
        }

        let res;
        if (ids.length > 0) {
          try {
            await client.query("SAVEPOINT save_ig_media_sp");
            res = await client.query(
              `INSERT INTO instagram_media
               (id, organization_id, instagram_account_id, media_id, media_type, caption, thumbnail_url, media_url, permalink, published_at, last_synced_at, platform, account_id)
               SELECT * FROM UNNEST(
                 $1::text[], $2::varchar[], $3::varchar[], $4::text[], $5::varchar[],
                 $6::text[], $7::text[], $8::text[], $9::text[], $10::timestamptz[],
                 $11::timestamptz[], $12::varchar[], $13::varchar[]
               )
               ON CONFLICT (instagram_account_id, media_id)
               DO UPDATE SET
                 caption = EXCLUDED.caption,
                 thumbnail_url = EXCLUDED.thumbnail_url,
                 media_url = EXCLUDED.media_url,
                 permalink = EXCLUDED.permalink,
                 last_synced_at = EXCLUDED.last_synced_at,
                 platform = EXCLUDED.platform,
                 account_id = EXCLUDED.account_id
               RETURNING *`,
              [
                ids,
                orgIds,
                igAccIds,
                mediaIds,
                mediaTypes,
                captions,
                thumbUrls,
                mediaUrls,
                permalinks,
                publishedAts,
                syncedAts,
                platforms,
                accIds,
              ]
            );
            await client.query("RELEASE SAVEPOINT save_ig_media_sp");
          } catch (insertErr) {
            await client.query("ROLLBACK TO SAVEPOINT save_ig_media_sp");
            if (insertErr.message && insertErr.message.includes("account_id")) {
              res = await client.query(
                `INSERT INTO instagram_media
                 (id, organization_id, instagram_account_id, media_id, media_type, caption, thumbnail_url, media_url, permalink, published_at, last_synced_at, platform)
                 SELECT * FROM UNNEST(
                   $1::text[], $2::varchar[], $3::varchar[], $4::text[], $5::varchar[],
                   $6::text[], $7::text[], $8::text[], $9::text[], $10::timestamptz[],
                   $11::timestamptz[], $12::varchar[]
                 )
                 ON CONFLICT (instagram_account_id, media_id)
                 DO UPDATE SET
                   caption = EXCLUDED.caption,
                   thumbnail_url = EXCLUDED.thumbnail_url,
                   media_url = EXCLUDED.media_url,
                   permalink = EXCLUDED.permalink,
                   last_synced_at = EXCLUDED.last_synced_at,
                   platform = EXCLUDED.platform
                 RETURNING *`,
                [
                  ids,
                  orgIds,
                  igAccIds,
                  mediaIds,
                  mediaTypes,
                  captions,
                  thumbUrls,
                  mediaUrls,
                  permalinks,
                  publishedAts,
                  syncedAts,
                  platforms,
                ]
              );
            } else {
              throw insertErr;
            }
          }
        }

        await client.query("COMMIT");
        return res?.rows || [];
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    const data = getFallbackData();
    if (!data.instagram_media) data.instagram_media = [];

    const saved = [];
    for (const item of mediaItems) {
      const mediaId = String(item.id || item.media_id);
      const existingIdx = data.instagram_media.findIndex(
        (m) => m.instagram_account_id === instagramAccountId && m.media_id === mediaId
      );

      const record = {
        id: `med_${mediaId}`,
        organization_id: organizationId,
        instagram_account_id: instagramAccountId,
        account_id: instagramAccountId,
        platform: item.platform || effectivePlatform,
        media_id: mediaId,
        media_type: item.mediaType || item.media_type || "IMAGE",
        caption: item.caption || null,
        thumbnail_url: item.thumbnailUrl || item.thumbnail_url || item.mediaUrl || item.media_url || null,
        media_url: item.mediaUrl || item.media_url || null,
        permalink: item.permalink || null,
        published_at: item.publishedAt || item.timestamp || now,
        like_count: item.likeCount || item.like_count || 0,
        comments_count: item.commentsCount || item.comments_count || 0,
        last_synced_at: now,
      };

      if (existingIdx !== -1) {
        data.instagram_media[existingIdx] = { ...data.instagram_media[existingIdx], ...record };
        saved.push(data.instagram_media[existingIdx]);
      } else {
        data.instagram_media.push(record);
        saved.push(record);
      }
    }

    saveFallbackData(data);
    return saved;
  },

  async listInstagramMedia(arg1, arg2, arg3) {
    let instagramAccountId = arg1;
    let options = typeof arg2 === "object" && arg2 !== null ? arg2 : {};
    if (typeof arg2 === "string") {
      instagramAccountId = arg2;
      options = typeof arg3 === "object" && arg3 !== null ? arg3 : {};
    }
    const limit = options.limit || 24;
    const offset = options.offset || 0;
    const platform = options.platform || "";

    const pool = getPool();
    if (pool) {
      let query = `SELECT * FROM instagram_media
         WHERE (instagram_account_id = $1 OR organization_id = $1)`;
      const params = [instagramAccountId];
      if (platform && platform !== "all") {
        params.push(platform);
        query += ` AND platform = $${params.length}`;
      }
      params.push(limit, offset);
      query += ` ORDER BY published_at DESC NULLS LAST LIMIT $${params.length - 1} OFFSET $${params.length}`;

      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let media = (data.instagram_media || []).filter(
      (m) =>
        m.instagram_account_id === instagramAccountId ||
        m.account_id === instagramAccountId ||
        m.organization_id === arg1 ||
        m.organization_id === instagramAccountId
    );
    if (platform && platform !== "all") {
      media = media.filter((m) => (m.platform || "instagram") === platform);
    }
    media.sort((a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0));
    return media.slice(offset, offset + limit);
  },

  // -------------------------------------------------------------
  // Instagram / Social Accounts Repository
  // -------------------------------------------------------------
  async saveInstagramAccount(account) {
    if (!account || !account.organizationId || !account.id) {
      throw new Error("organizationId and id are required to save Instagram account");
    }

    const pool = getPool();
    const now = new Date().toISOString();
    const record = {
      id: account.id,
      organization_id: account.organizationId,
      instagram_business_id: account.instagramBusinessId || account.id,
      username: account.username,
      name: account.name || account.username,
      profile_picture_url: account.profilePictureUrl || null,
      account_type: account.accountType || "BUSINESS",
      page_id: account.pageId || null,
      page_name: account.pageName || null,
      encrypted_access_token: account.encryptedAccessToken,
      encrypted_page_token: account.encryptedPageToken || null,
      status: account.status || "connected",
      token_expires_at: account.tokenExpiresAt || null,
      connected_at: account.connectedAt || now,
      updated_at: now,
      platform: account.platform || "instagram",
      login_provider: account.loginProvider || account.login_provider || (account.platform === "facebook" ? "facebook" : "instagram"),
    };

    if (pool) {
      // Ensure target organization exists to satisfy foreign key constraint
      await pool.query(
        `INSERT INTO organizations (id, name, slug, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING`,
        [record.organization_id, "Default Workspace", `workspace-${record.organization_id}`, now]
      );

      const res = await pool.query(
        `INSERT INTO instagram_accounts
         (id, organization_id, instagram_business_id, username, name, profile_picture_url, account_type, page_id, page_name, encrypted_access_token, encrypted_page_token, status, token_expires_at, connected_at, updated_at, platform, login_provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (organization_id, instagram_business_id)
         DO UPDATE SET
           username = EXCLUDED.username,
           name = EXCLUDED.name,
           profile_picture_url = EXCLUDED.profile_picture_url,
           account_type = EXCLUDED.account_type,
           page_id = EXCLUDED.page_id,
           page_name = EXCLUDED.page_name,
           encrypted_access_token = EXCLUDED.encrypted_access_token,
           encrypted_page_token = EXCLUDED.encrypted_page_token,
           status = EXCLUDED.status,
           token_expires_at = EXCLUDED.token_expires_at,
           updated_at = EXCLUDED.updated_at,
           platform = EXCLUDED.platform,
           login_provider = EXCLUDED.login_provider
         RETURNING *`,
        [
          record.id,
          record.organization_id,
          record.instagram_business_id,
          record.username,
          record.name,
          record.profile_picture_url,
          record.account_type,
          record.page_id,
          record.page_name,
          record.encrypted_access_token,
          record.encrypted_page_token,
          record.status,
          record.token_expires_at,
          record.connected_at,
          record.updated_at,
          record.platform,
          record.login_provider,
        ]
      );
      return res.rows[0];
    }

    const data = getFallbackData();
    if (!data.instagram_accounts) data.instagram_accounts = [];

    const existingIdx = data.instagram_accounts.findIndex(
      (a) =>
        a.organization_id === record.organization_id &&
        (a.id === record.id || a.instagram_business_id === record.instagram_business_id)
    );

    if (existingIdx !== -1) {
      data.instagram_accounts[existingIdx] = { ...data.instagram_accounts[existingIdx], ...record };
    } else {
      data.instagram_accounts.push(record);
    }

    saveFallbackData(data);
    return record;
  },

  async listInstagramAccounts(organizationId) {
    if (!organizationId) return [];

    const pool = getPool();
    if (pool) {
      let res = await pool.query(
        `SELECT * FROM instagram_accounts WHERE organization_id = $1 AND status = 'connected' ORDER BY connected_at DESC`,
        [organizationId]
      );
      if (res.rows.length === 0 && organizationId === "default_org") {
        res = await pool.query(
          `SELECT * FROM instagram_accounts WHERE status = 'connected' ORDER BY connected_at DESC LIMIT 4`
        );
      }
      return res.rows.map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        instagramBusinessId: r.instagram_business_id,
        instagramUserId: r.instagram_user_id || null,
        instagramBusinessAccountId: r.instagram_business_account_id || null,
        facebookPageId: r.facebook_page_id || null,
        webhookSubscriptionStatus: r.webhook_subscription_status || "subscribed",
        webhookSubscribedAt: r.webhook_subscribed_at || null,
        username: r.username,
        name: r.name,
        profilePictureUrl: r.profile_picture_url,
        accountType: r.account_type,
        pageId: r.page_id,
        pageName: r.page_name,
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        status: r.status,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || (r.platform === "facebook" ? "facebook" : "instagram"),
      }));
    }

    const data = getFallbackData();
    let accounts = (data.instagram_accounts || []).filter(
      (a) => a.organization_id === organizationId && a.status === "connected"
    );
    if (accounts.length === 0 && organizationId === "default_org") {
      accounts = (data.instagram_accounts || []).filter((a) => a.status === "connected");
    }

    return accounts.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      instagramBusinessId: r.instagram_business_id,
      username: r.username,
      name: r.name,
      profilePictureUrl: r.profile_picture_url,
      accountType: r.account_type,
      pageId: r.page_id,
      pageName: r.page_name,
      encryptedAccessToken: r.encrypted_access_token,
      encryptedPageToken: r.encrypted_page_token,
      status: r.status,
      tokenExpiresAt: r.token_expires_at,
      connectedAt: r.connected_at,
      platform: r.platform || "instagram",
    }));
  },

  async listAllInstagramAccounts() {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT * FROM instagram_accounts WHERE status = 'connected' ORDER BY connected_at DESC`
      );
      return res.rows.map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        instagramBusinessId: r.instagram_business_id,
        instagramUserId: r.instagram_user_id || null,
        instagramBusinessAccountId: r.instagram_business_account_id || null,
        facebookPageId: r.facebook_page_id || null,
        webhookSubscriptionStatus: r.webhook_subscription_status || "subscribed",
        webhookSubscribedAt: r.webhook_subscribed_at || null,
        username: r.username,
        name: r.name,
        profilePictureUrl: r.profile_picture_url,
        accountType: r.account_type,
        pageId: r.page_id,
        pageName: r.page_name,
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        status: r.status,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || (r.platform === "facebook" ? "facebook" : "instagram"),
      }));
    }

    const data = getFallbackData();
    return (data.instagram_accounts || []).filter((a) => a.status === "connected").map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      instagramBusinessId: r.instagram_business_id,
      username: r.username,
      name: r.name,
      profilePictureUrl: r.profile_picture_url,
      accountType: r.account_type,
      pageId: r.page_id,
      pageName: r.page_name,
      encryptedAccessToken: r.encrypted_access_token,
      encryptedPageToken: r.encrypted_page_token,
      status: r.status,
      tokenExpiresAt: r.token_expires_at,
      connectedAt: r.connected_at,
      platform: r.platform || "instagram",
    }));
  },

  async findInstagramAccount(organizationId, accountId) {
    if (!organizationId || !accountId) return null;

    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT * FROM instagram_accounts
         WHERE organization_id = $1
           AND (id = $2 OR instagram_business_id = $2 OR instagram_user_id = $2 OR page_id = $2 OR facebook_page_id = $2)
         LIMIT 1`,
        [organizationId, accountId]
      );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        organizationId: r.organization_id,
        instagramBusinessId: r.instagram_business_id,
        instagramUserId: r.instagram_user_id || null,
        instagramBusinessAccountId: r.instagram_business_account_id || null,
        facebookPageId: r.facebook_page_id || null,
        webhookSubscriptionStatus: r.webhook_subscription_status || "subscribed",
        webhookSubscribedAt: r.webhook_subscribed_at || null,
        username: r.username,
        name: r.name,
        profilePictureUrl: r.profile_picture_url,
        accountType: r.account_type,
        pageId: r.page_id,
        pageName: r.page_name,
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        status: r.status,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || (r.platform === "facebook" ? "facebook" : "instagram"),
      };
    }

    const data = getFallbackData();
    const r = (data.instagram_accounts || []).find(
      (a) =>
        a.organization_id === organizationId &&
        (a.id === accountId ||
          a.instagram_business_id === accountId ||
          a.instagram_user_id === accountId ||
          a.page_id === accountId ||
          a.facebook_page_id === accountId)
    );
    if (!r) return null;
    return {
      id: r.id,
      organizationId: r.organization_id,
      instagramBusinessId: r.instagram_business_id,
      instagramUserId: r.instagram_user_id || null,
      instagramBusinessAccountId: r.instagram_business_account_id || null,
      facebookPageId: r.facebook_page_id || null,
      webhookSubscriptionStatus: r.webhook_subscription_status || "subscribed",
      webhookSubscribedAt: r.webhook_subscribed_at || null,
      username: r.username,
      name: r.name,
      profilePictureUrl: r.profile_picture_url,
      accountType: r.account_type,
      pageId: r.page_id,
      pageName: r.page_name,
      encryptedAccessToken: r.encrypted_access_token,
      encryptedPageToken: r.encrypted_page_token,
      status: r.status,
      tokenExpiresAt: r.token_expires_at,
      connectedAt: r.connected_at,
      platform: r.platform || "instagram",
    };
  },

  async findAccountByAnyId(accountId, preferredPlatform = null) {
    if (!accountId) return null;
    const preferFb = preferredPlatform === "facebook" || preferredPlatform === "facebook_page";
    const pool = getPool();
    if (pool) {
      const res = preferredPlatform
        ? await pool.query(
            `SELECT * FROM instagram_accounts
             WHERE status = 'connected'
               AND (id = $1 OR instagram_business_id = $1 OR instagram_user_id = $1 OR page_id = $1 OR facebook_page_id = $1)
             ORDER BY
               CASE
                 WHEN $2::boolean AND platform IN ('facebook', 'facebook_page') THEN 0
                 WHEN NOT $2::boolean AND platform = 'instagram' THEN 0
                 ELSE 1
               END,
               connected_at DESC
             LIMIT 1`,
            [accountId, preferFb]
          )
        : await pool.query(
            `SELECT * FROM instagram_accounts
             WHERE status = 'connected'
               AND (id = $1 OR instagram_business_id = $1 OR instagram_user_id = $1 OR page_id = $1 OR facebook_page_id = $1)
             ORDER BY connected_at DESC
             LIMIT 1`,
            [accountId]
          );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        organizationId: r.organization_id,
        instagramBusinessId: r.instagram_business_id,
        instagramUserId: r.instagram_user_id || null,
        instagramBusinessAccountId: r.instagram_business_account_id || null,
        facebookPageId: r.facebook_page_id || null,
        webhookSubscriptionStatus: r.webhook_subscription_status || "subscribed",
        webhookSubscribedAt: r.webhook_subscribed_at || null,
        username: r.username,
        name: r.name,
        profilePictureUrl: r.profile_picture_url,
        accountType: r.account_type,
        pageId: r.page_id,
        pageName: r.page_name,
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        status: r.status,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || (r.platform === "facebook" || r.platform === "facebook_page" ? "facebook" : "instagram"),
      };
    }

    const data = getFallbackData();
    const candidates = (data.instagram_accounts || []).filter(
      (a) =>
        a.status === "connected" &&
        (a.id === accountId ||
          a.instagram_business_id === accountId ||
          a.instagram_user_id === accountId ||
          a.page_id === accountId ||
          a.facebook_page_id === accountId)
    );
    const r =
      (preferredPlatform
        ? candidates.find((a) =>
            preferFb
              ? a.platform === "facebook" || a.platform === "facebook_page"
              : a.platform === "instagram"
          )
        : null) || candidates[0];
    if (!r) return null;
    return {
      id: r.id,
      organizationId: r.organization_id,
      instagramBusinessId: r.instagram_business_id,
      username: r.username,
      name: r.name,
      profilePictureUrl: r.profile_picture_url,
      accountType: r.account_type,
      pageId: r.page_id,
      pageName: r.page_name,
      encryptedAccessToken: r.encrypted_access_token,
      encryptedPageToken: r.encrypted_page_token,
      status: r.status,
      tokenExpiresAt: r.token_expires_at,
      connectedAt: r.connected_at,
      platform: r.platform || "instagram",
      loginProvider: r.login_provider || (r.platform === "facebook" || r.platform === "facebook_page" ? "facebook" : "instagram"),
    };
  },

  async updateInstagramAccountWebhook(accountId, { status = "subscribed", error = null } = {}) {
    const pool = getPool();
    const now = new Date().toISOString();
    if (pool) {
      await pool.query(
        `UPDATE instagram_accounts
         SET webhook_subscription_status = $1,
             webhook_subscribed_at = $2,
             last_webhook_at = $2,
             last_error = $3,
             updated_at = $2
         WHERE id = $4 OR instagram_business_id = $4 OR page_id = $4 OR facebook_page_id = $4`,
        [status, now, error, accountId]
      );
      return;
    }
    const data = getFallbackData();
    const acc = (data.instagram_accounts || []).find(
      (a) => a.id === accountId || a.instagram_business_id === accountId || a.page_id === accountId
    );
    if (acc) {
      acc.webhook_subscription_status = status;
      acc.webhook_subscribed_at = now;
      acc.last_webhook_at = now;
      acc.last_error = error;
      acc.updated_at = now;
      saveFallbackData(data);
    }
  },

  async listAccountsNeedingTokenRefresh({ withinDays = 10, fallbackNullAgeDays = 45 } = {}) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT id, organization_id, username, platform, login_provider,
                encrypted_access_token, encrypted_page_token, token_expires_at,
                connected_at, updated_at
         FROM instagram_accounts
         WHERE status = 'connected'
           AND (encrypted_access_token IS NOT NULL OR encrypted_page_token IS NOT NULL)
           AND (
             (token_expires_at IS NOT NULL AND token_expires_at <= NOW() + ($1 * INTERVAL '1 day'))
             OR (token_expires_at IS NULL AND COALESCE(updated_at, connected_at) <= NOW() - ($2 * INTERVAL '1 day'))
           )
         ORDER BY token_expires_at ASC NULLS FIRST`,
        [withinDays, fallbackNullAgeDays]
      );
      return res.rows.map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        username: r.username,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || "instagram",
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        updatedAt: r.updated_at,
      }));
    }

    const data = getFallbackData();
    const nowMs = Date.now();
    const expiringCutoffMs = nowMs + withinDays * 24 * 60 * 60 * 1000;
    const staleNullCutoffMs = nowMs - fallbackNullAgeDays * 24 * 60 * 60 * 1000;

    return (data.instagram_accounts || [])
      .filter((a) => {
        if (a.status !== "connected") return false;
        if (!a.encrypted_access_token && !a.encrypted_page_token) return false;
        if (a.token_expires_at) {
          return new Date(a.token_expires_at).getTime() <= expiringCutoffMs;
        }
        const refTs = new Date(a.updated_at || a.connected_at || 0).getTime();
        return refTs > 0 && refTs <= staleNullCutoffMs;
      })
      .map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        username: r.username,
        platform: r.platform || "instagram",
        loginProvider: r.login_provider || "instagram",
        encryptedAccessToken: r.encrypted_access_token,
        encryptedPageToken: r.encrypted_page_token,
        tokenExpiresAt: r.token_expires_at,
        connectedAt: r.connected_at,
        updatedAt: r.updated_at,
      }));
  },

  async updateAccountRefreshedTokens(
    accountId,
    { encryptedAccessToken = null, encryptedPageToken = null, tokenExpiresAt = null } = {}
  ) {
    if (!accountId) return;
    const pool = getPool();
    const now = new Date().toISOString();
    if (pool) {
      await pool.query(
        `UPDATE instagram_accounts
         SET encrypted_access_token = COALESCE($1, encrypted_access_token),
             encrypted_page_token = COALESCE($2, encrypted_page_token),
             token_expires_at = COALESCE($3, token_expires_at),
             updated_at = $4
         WHERE id = $5`,
        [encryptedAccessToken, encryptedPageToken, tokenExpiresAt, now, accountId]
      );
      return;
    }

    const data = getFallbackData();
    const acc = (data.instagram_accounts || []).find((a) => a.id === accountId);
    if (acc) {
      if (encryptedAccessToken) acc.encrypted_access_token = encryptedAccessToken;
      if (encryptedPageToken) acc.encrypted_page_token = encryptedPageToken;
      if (tokenExpiresAt) acc.token_expires_at = tokenExpiresAt;
      acc.updated_at = now;
      saveFallbackData(data);
    }
  },

  async deleteInstagramAccount(organizationId, accountId) {
    if (!organizationId || !accountId) return false;

    const pool = getPool();
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const accRes = await client.query(
          `UPDATE instagram_accounts
           SET status = 'disconnected',
               updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1
             AND (id = $2 OR instagram_business_id = $2 OR page_id = $2)
           RETURNING id, instagram_business_id`,
          [organizationId, accountId]
        );
        if (accRes.rows.length === 0) {
          await client.query("ROLLBACK");
          return false;
        }
        const targetIds = Array.from(
          new Set(
            [
              accountId,
              ...accRes.rows.flatMap((r) => [r.id, r.instagram_business_id]),
            ].filter(Boolean)
          )
        );
        await client.query(
          `UPDATE automations
           SET status = 'paused',
               updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1
             AND status = 'active'
             AND (account_id = ANY($2) OR instagram_account_id = ANY($2))`,
          [organizationId, targetIds]
        );
        await client.query("COMMIT");
        return true;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }

    const data = getFallbackData();
    if (!data.instagram_accounts) return false;
    const item = data.instagram_accounts.find(
      (a) => a.organization_id === organizationId && (a.id === accountId || a.instagram_business_id === accountId)
    );
    if (item) {
      item.status = "disconnected";
      item.updated_at = new Date().toISOString();
      saveFallbackData(data);
      return true;
    }
    return false;
  },

  // -------------------------------------------------------------
  // Automations
  // -------------------------------------------------------------
  async createAutomation({
    id,
    userId = null,
    organizationId,
    instagramAccountId = null,
    accountId = null,
    platform = "instagram",
    name,
    triggerType = "comment",
    postId = null,
    postCaption = null,
    postThumbnailUrl = null,
    postPermalink = null,
    triggerKeyword = null,
    triggerKeywords = null,
    keywordMatchType = "contains",
    publicReplyEnabled = true,
    publicReplyText = null,
    dmEnabled = true,
    dmMessageText = null,
    antiSpamProtection = true,
    safeInboxMode = null,
    status = "active",
  }) {
    const autoId = id || (typeof crypto !== "undefined" && crypto.randomUUID ? `auto_${crypto.randomUUID()}` : `auto_${Date.now()}`);
    const now = new Date().toISOString();
    const formattedKeywords = Array.isArray(triggerKeywords)
      ? triggerKeywords.join(",")
      : (triggerKeywords || triggerKeyword || null);
    const effectiveAccountId = accountId || instagramAccountId;
    const effectivePlatform = platform || "instagram";
    const resolvedSafeInbox = (safeInboxMode ?? antiSpamProtection ?? true) !== false;

    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO automations
         (id, user_id, organization_id, instagram_account_id, account_id, platform, name, trigger_type, post_id, post_caption, post_thumbnail_url, post_permalink, trigger_keyword, trigger_keywords, keyword_match_type, public_reply_enabled, public_reply_text, dm_enabled, dm_message_text, anti_spam_protection, safe_inbox_mode, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         RETURNING *`,
        [
          autoId,
          userId,
          organizationId,
          effectiveAccountId,
          effectiveAccountId,
          effectivePlatform,
          name,
          triggerType,
          postId,
          postCaption,
          postThumbnailUrl,
          postPermalink,
          triggerKeyword || formattedKeywords,
          formattedKeywords,
          keywordMatchType,
          publicReplyEnabled,
          publicReplyText,
          dmEnabled,
          dmMessageText,
          resolvedSafeInbox,
          resolvedSafeInbox,
          status,
          now,
          now,
        ]
      );
      return res.rows[0];
    }
    const data = getFallbackData();
    if (!data.automations) data.automations = [];
    const automation = {
      id: autoId,
      user_id: userId,
      organization_id: organizationId,
      instagram_account_id: effectiveAccountId,
      account_id: effectiveAccountId,
      platform: effectivePlatform,
      name,
      trigger_type: triggerType,
      post_id: postId,
      post_caption: postCaption,
      post_thumbnail_url: postThumbnailUrl,
      post_permalink: postPermalink,
      trigger_keyword: triggerKeyword || formattedKeywords,
      trigger_keywords: formattedKeywords,
      keyword_match_type: keywordMatchType,
      public_reply_enabled: publicReplyEnabled,
      public_reply_text: publicReplyText,
      dm_enabled: dmEnabled,
      dm_message_text: dmMessageText,
      anti_spam_protection: resolvedSafeInbox,
      safe_inbox_mode: resolvedSafeInbox,
      execution_count: 0,
      last_executed_at: null,
      status,
      created_at: now,
      updated_at: now,
    };
    data.automations.push(automation);
    saveFallbackData(data);
    return automation;
  },

  async listAutomations(organizationId, { platform = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT * FROM automations WHERE organization_id = $1";
      const params = [organizationId];
      if (platform && platform !== "all") {
        params.push(platform);
        query += ` AND (platform = $${params.length} OR platform = 'all')`;
      }
      query += " ORDER BY created_at DESC";
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let automations = (data.automations || []).filter((a) => a.organization_id === organizationId);
    if (platform && platform !== "all") {
      automations = automations.filter((a) => !a.platform || a.platform === "all" || a.platform === platform);
    }
    return automations;
  },

  async listAllAutomations({ status = "" } = {}) {
    const pool = getPool();
    if (pool) {
      let query = "SELECT * FROM automations";
      const params = [];
      if (status) {
        params.push(status);
        query += " WHERE status = $1";
      }
      query += " ORDER BY created_at DESC";
      const res = await pool.query(query, params);
      return res.rows;
    }
    const data = getFallbackData();
    let automations = data.automations || [];
    if (status) {
      automations = automations.filter((a) => a.status === status);
    }
    return automations;
  },

  async findAutomationById(id) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query("SELECT * FROM automations WHERE id = $1 LIMIT 1", [id]);
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const automations = data.automations || [];
    return automations.find((a) => a.id === id) || null;
  },

  async getAutomation(id, organizationId = null) {
    const automation = await this.findAutomationById(id);
    if (!automation) return null;
    if (organizationId && automation.organization_id !== organizationId) {
      return null;
    }
    return automation;
  },

  async updateAutomation(id, updates = {}) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      const keys = Object.keys(updates);
      if (keys.length === 0) return this.findAutomationById(id);
      const setClauses = keys.map((k, i) => `${k} = $${i + 1}`);
      setClauses.push(`updated_at = $${keys.length + 1}`);
      const values = [...Object.values(updates), now, id];
      const res = await pool.query(
        `UPDATE automations SET ${setClauses.join(", ")} WHERE id = $${values.length} RETURNING *`,
        values
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    if (!data.automations) data.automations = [];
    const idx = data.automations.findIndex((a) => a.id === id);
    if (idx !== -1) {
      data.automations[idx] = {
        ...data.automations[idx],
        ...updates,
        updated_at: now,
      };
      saveFallbackData(data);
      return data.automations[idx];
    }
    return null;
  },

  async deleteAutomation(id) {
    const pool = getPool();
    if (pool) {
      await pool.query("DELETE FROM automations WHERE id = $1", [id]);
      return true;
    }
    const data = getFallbackData();
    if (!data.automations) return true;
    const initialLen = data.automations.length;
    data.automations = data.automations.filter((a) => a.id !== id);
    if (data.automations.length !== initialLen) {
      saveFallbackData(data);
    }
    return true;
  },

  // -------------------------------------------------------------
  // Automation Executions & Idempotency Repository
  // -------------------------------------------------------------
  async recordAutomationExecution({
    id,
    automationId,
    automationName = null,
    organizationId,
    platform = "instagram",
    accountId = null,
    instagramAccountId = null,
    accountUsername = null,
    triggerType = "comment",
    stepFailed = null,
    errorCode = null,
    commentId,
    postId = null,
    commenterId = null,
    commenterUsername = null,
    commentText = null,
    matchedKeyword = null,
    publicReplyStatus = "skipped",
    publicReplyId = null,
    dmStatus = "skipped",
    dmId = null,
    status = "success",
    errorMessage = null,
    durationMs = null,
  }) {
    const execId = id || `exec_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const now = new Date().toISOString();
    const effectiveAccountId = accountId || instagramAccountId;
    const effectivePlatform = platform || "instagram";

    const pool = getPool();
    if (pool) {
      try {
        const res = await pool.query(
          `INSERT INTO automation_executions
           (id, automation_id, automation_name, organization_id, instagram_account_id, account_id, account_username, platform, trigger_type, step_failed, error_code, comment_id, post_id, commenter_id, commenter_username, comment_text, matched_keyword, public_reply_status, public_reply_id, dm_status, dm_id, status, error_message, duration_ms, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
           ON CONFLICT (automation_id, comment_id) DO NOTHING
           RETURNING *`,
          [
            execId,
            automationId,
            automationName,
            organizationId,
            effectiveAccountId,
            effectiveAccountId,
            accountUsername,
            effectivePlatform,
            triggerType,
            stepFailed,
            errorCode,
            commentId,
            postId,
            commenterId,
            commenterUsername,
            commentText,
            matchedKeyword,
            publicReplyStatus,
            publicReplyId,
            dmStatus,
            dmId,
            status,
            errorMessage,
            durationMs,
            now,
          ]
        );
        return res.rows[0] || null;
      } catch (err) {
        if (err.code === "23505") return null; // Duplicate execution prevented
        throw err;
      }
    }

    const data = getFallbackData();
    if (!data.automation_executions) data.automation_executions = [];

    // Idempotency check: same automation_id and comment_id
    const exists = data.automation_executions.some(
      (e) => e.automation_id === automationId && e.comment_id === commentId
    );
    if (exists) return null;

    const record = {
      id: execId,
      automation_id: automationId,
      automation_name: automationName,
      organization_id: organizationId,
      instagram_account_id: effectiveAccountId,
      account_id: effectiveAccountId,
      account_username: accountUsername,
      platform: effectivePlatform,
      trigger_type: triggerType,
      step_failed: stepFailed,
      error_code: errorCode,
      comment_id: commentId,
      post_id: postId,
      commenter_id: commenterId,
      commenter_username: commenterUsername,
      comment_text: commentText,
      matched_keyword: matchedKeyword,
      public_reply_status: publicReplyStatus,
      public_reply_id: publicReplyId,
      dm_status: dmStatus,
      dm_id: dmId,
      status,
      error_message: errorMessage,
      duration_ms: durationMs,
      created_at: now,
    };

    data.automation_executions.push(record);
    saveFallbackData(data);
    return record;
  },

  async recordAutomationLog({
    id,
    organizationId,
    automationId = null,
    automationName = null,
    accountId = null,
    accountUsername = null,
    platform = "instagram",
    triggerType = "comment",
    status = "success",
    stepFailed = null,
    errorCode = null,
    errorMessage = null,
    durationMs = null,
    metaDeliveryLagMs = null,
    dbLookupMs = null,
    publicReplyMs = null,
    privateDmMs = null,
    totalProcessingMs = null,
    details = {},
  }) {
    const logId = id || `alog_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const now = new Date().toISOString();
    const timing = details?.timing || {};
    const resolvedTotalMs =
      totalProcessingMs ?? durationMs ?? timing.total_processing_ms ?? null;
    const resolvedLagMs = metaDeliveryLagMs ?? timing.meta_delivery_lag_ms ?? null;
    const resolvedDbLookupMs = dbLookupMs ?? timing.db_lookup_ms ?? null;
    const resolvedPubMs = publicReplyMs ?? timing.public_reply_ms ?? null;
    const resolvedDmMs = privateDmMs ?? timing.private_dm_ms ?? null;

    const toIntOrNull = (val) =>
      val !== null && val !== undefined && Number.isFinite(Number(val)) ? Math.round(Number(val)) : null;

    const pool = getPool();
    if (pool) {
      try {
        const res = await pool.query(
          `INSERT INTO automation_logs
           (id, organization_id, automation_id, automation_name, account_id, account_username, platform, trigger_type, status, step_failed, error_code, error_message, duration_ms, meta_delivery_lag_ms, db_lookup_ms, public_reply_ms, private_dm_ms, total_processing_ms, details, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
           RETURNING *`,
          [
            logId,
            organizationId,
            automationId,
            automationName,
            accountId,
            accountUsername,
            platform,
            triggerType,
            status,
            stepFailed,
            errorCode,
            errorMessage,
            toIntOrNull(resolvedTotalMs),
            toIntOrNull(resolvedLagMs),
            toIntOrNull(resolvedDbLookupMs),
            toIntOrNull(resolvedPubMs),
            toIntOrNull(resolvedDmMs),
            toIntOrNull(resolvedTotalMs),
            JSON.stringify(details || {}),
            now,
          ]
        );
        return res.rows[0];
      } catch (err) {
        console.warn("[Database] recordAutomationLog full insert fallback:", err.message);
        try {
          const fallbackRes = await pool.query(
            `INSERT INTO automation_logs
             (id, organization_id, automation_id, automation_name, account_id, account_username, platform, trigger_type, status, step_failed, error_code, error_message, duration_ms, details, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
             RETURNING *`,
            [
              logId,
              organizationId,
              automationId,
              automationName,
              accountId,
              accountUsername,
              platform,
              triggerType,
              status,
              stepFailed,
              errorCode,
              errorMessage,
              toIntOrNull(resolvedTotalMs),
              JSON.stringify(details || {}),
              now,
            ]
          );
          return fallbackRes.rows[0];
        } catch (innerErr) {
          console.error("[Database] recordAutomationLog error:", innerErr.message);
        }
      }
    }

    const data = getFallbackData();
    if (!data.automation_logs) data.automation_logs = [];
    const record = {
      id: logId,
      organization_id: organizationId,
      automation_id: automationId,
      automation_name: automationName,
      account_id: accountId,
      account_username: accountUsername,
      platform,
      trigger_type: triggerType,
      status,
      step_failed: stepFailed,
      error_code: errorCode,
      error_message: errorMessage,
      duration_ms: toIntOrNull(resolvedTotalMs),
      meta_delivery_lag_ms: toIntOrNull(resolvedLagMs),
      db_lookup_ms: toIntOrNull(resolvedDbLookupMs),
      public_reply_ms: toIntOrNull(resolvedPubMs),
      private_dm_ms: toIntOrNull(resolvedDmMs),
      total_processing_ms: toIntOrNull(resolvedTotalMs),
      details,
      created_at: now,
    };
    data.automation_logs.unshift(record);
    if (data.automation_logs.length > 500) {
      data.automation_logs = data.automation_logs.slice(0, 500);
    }
    saveFallbackData(data);
    return record;
  },

  async listAutomationLogs({ organizationId, platform = "all", status = "all", limit = 50, offset = 0 } = {}) {
    if (!organizationId) return [];
    const pool = getPool();
    if (pool) {
      let query = `SELECT * FROM automation_logs WHERE organization_id = $1`;
      const params = [organizationId];
      let paramIdx = 2;

      if (platform && platform !== "all") {
        if (platform === "facebook" || platform === "facebook_page") {
          query += ` AND (platform = 'facebook' OR platform = 'facebook_page')`;
        } else {
          query += ` AND platform = $${paramIdx}`;
          params.push(platform);
          paramIdx++;
        }
      }

      if (status && status !== "all") {
        if (status === "errors" || status === "failed" || status === "errors_only") {
          query += ` AND (status = 'failed' OR status = 'partial_error')`;
        } else if (status === "delivered" || status === "success") {
          query += ` AND status = 'success'`;
        } else {
          query += ` AND status = $${paramIdx}`;
          params.push(status);
          paramIdx++;
        }
      }

      query += ` ORDER BY created_at DESC LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
      params.push(limit, offset);

      const res = await pool.query(query, params);
      return res.rows.map((r) => {
        const parsedDetails =
          typeof r.details === "string" ? JSON.parse(r.details || "{}") : (r.details || {});
        return {
          id: r.id,
          organizationId: r.organization_id,
          automationId: r.automation_id,
          automationName: r.automation_name,
          accountId: r.account_id,
          accountUsername: r.account_username,
          platform: r.platform,
          triggerType: r.trigger_type,
          status: r.status,
          stepFailed: r.step_failed,
          errorCode: r.error_code,
          errorMessage: r.error_message,
          durationMs:
            r.duration_ms ?? parsedDetails?.timing?.total_processing_ms ?? parsedDetails?.duration_ms ?? null,
          details: parsedDetails,
          createdAt: r.created_at,
        };
      });
    }

    const data = getFallbackData();
    let logs = (data.automation_logs || []).filter((l) => l.organization_id === organizationId);
    if (platform && platform !== "all") {
      const isFb = platform === "facebook" || platform === "facebook_page";
      logs = logs.filter((l) => (isFb ? l.platform === "facebook" || l.platform === "facebook_page" : l.platform === platform));
    }
    if (status && status !== "all") {
      if (status === "errors" || status === "failed" || status === "errors_only") {
        logs = logs.filter((l) => l.status === "failed" || l.status === "partial_error");
      } else if (status === "delivered" || status === "success") {
        logs = logs.filter((l) => l.status === "success");
      }
    }
    logs.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return logs.slice(offset, offset + limit).map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      automationId: r.automation_id,
      automationName: r.automation_name,
      accountId: r.account_id,
      accountUsername: r.account_username,
      platform: r.platform,
      triggerType: r.trigger_type,
      status: r.status,
      stepFailed: r.step_failed,
      errorCode: r.error_code,
      errorMessage: r.error_message,
      durationMs: r.total_processing_ms ?? r.duration_ms ?? r.details?.timing?.total_processing_ms ?? r.details?.duration_ms ?? null,
      details: r.details || {},
      createdAt: r.created_at,
    }));
  },

  async findLatestAutomationExecutionForCommenter(organizationId, accountId, commenterId) {
    if (!organizationId || !commenterId) return null;
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `SELECT automation_id
         FROM automation_executions
         WHERE organization_id = $1
           AND commenter_id = $2
           AND ($3::text IS NULL OR account_id = $3 OR instagram_account_id = $3)
           AND created_at >= NOW() - INTERVAL '24 hours'
         ORDER BY created_at DESC
         LIMIT 1`,
        [organizationId, String(commenterId), accountId ? String(accountId) : null]
      );
      return res.rows[0]?.automation_id || null;
    }
    const data = getFallbackData();
    const match = (data.automation_executions || [])
      .filter(
        (e) =>
          e.organization_id === organizationId &&
          String(e.commenter_id) === String(commenterId) &&
          (!accountId || String(e.account_id) === String(accountId) || String(e.instagram_account_id) === String(accountId))
      )
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
    return match?.automation_id || null;
  },

  // -------------------------------------------------------------
  // Viral-Spike Webhook Spillover Queue Repository
  // -------------------------------------------------------------
  async enqueueWebhookQueueItem({
    organizationId,
    instagramAccountId,
    commentId,
    payload,
    commentCreatedAt = null,
    lastError = null,
  }) {
    if (!organizationId || !instagramAccountId || !commentId) {
      return { enqueued: false, duplicate: false };
    }
    const createdIso = commentCreatedAt ? new Date(commentCreatedAt).toISOString() : null;
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `INSERT INTO webhook_queue
         (organization_id, instagram_account_id, comment_id, payload, status, attempts, next_attempt_at, comment_created_at, last_error, created_at)
         VALUES ($1, $2, $3, $4::jsonb, 'pending', 0, NOW(), $5, $6, NOW())
         ON CONFLICT (comment_id) DO NOTHING
         RETURNING id`,
        [
          organizationId,
          String(instagramAccountId),
          String(commentId),
          JSON.stringify(payload || {}),
          createdIso,
          lastError ? String(lastError).slice(0, 500) : null,
        ]
      );
      return {
        enqueued: res.rows.length > 0,
        duplicate: res.rows.length === 0,
        id: res.rows[0]?.id || null,
      };
    }

    const data = getFallbackData();
    if (!data.webhook_queue) data.webhook_queue = [];
    if (data.webhook_queue.some((q) => q.comment_id === String(commentId))) {
      return { enqueued: false, duplicate: true };
    }
    const item = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `wq_${Date.now()}`,
      organization_id: organizationId,
      instagram_account_id: String(instagramAccountId),
      comment_id: String(commentId),
      payload: payload || {},
      status: "pending",
      attempts: 0,
      next_attempt_at: new Date().toISOString(),
      comment_created_at: createdIso,
      last_error: lastError,
      created_at: new Date().toISOString(),
    };
    data.webhook_queue.push(item);
    saveFallbackData(data);
    return { enqueued: true, duplicate: false, id: item.id };
  },

  async expireOldWebhookQueueItems() {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `UPDATE webhook_queue
         SET status = 'expired',
             last_error = COALESCE(last_error, 'Exceeded Meta 7-day private reply window (6d 23h cutoff)')
         WHERE status IN ('pending', 'processing')
           AND COALESCE(comment_created_at, created_at) < NOW() - INTERVAL '6 days 23 hours'
         RETURNING id`
      );
      return res.rows.length;
    }

    const data = getFallbackData();
    if (!data.webhook_queue) return 0;
    const cutoffMs = Date.now() - (6 * 24 + 23) * 60 * 60 * 1000;
    let expiredCount = 0;
    for (const item of data.webhook_queue) {
      const ts = new Date(item.comment_created_at || item.created_at).getTime();
      if ((item.status === "pending" || item.status === "processing") && ts < cutoffMs) {
        item.status = "expired";
        item.last_error = item.last_error || "Exceeded Meta 7-day private reply window (6d 23h cutoff)";
        expiredCount++;
      }
    }
    if (expiredCount > 0) saveFallbackData(data);
    return expiredCount;
  },

  async claimWebhookQueueBatch({ perAccountLimit = 11, maxTotal = 110 } = {}) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        `WITH account_batches AS (
           SELECT wq.id
           FROM (
             SELECT DISTINCT instagram_account_id
             FROM webhook_queue
             WHERE status = 'pending'
               AND next_attempt_at <= NOW()
               AND COALESCE(comment_created_at, created_at) >= NOW() - INTERVAL '6 days 23 hours'
           ) accs
           CROSS JOIN LATERAL (
             SELECT q.id
             FROM webhook_queue q
             WHERE q.instagram_account_id = accs.instagram_account_id
               AND q.status = 'pending'
               AND q.next_attempt_at <= NOW()
               AND COALESCE(q.comment_created_at, q.created_at) >= NOW() - INTERVAL '6 days 23 hours'
             ORDER BY q.created_at ASC
             LIMIT $1
             FOR UPDATE OF q SKIP LOCKED
           ) wq
           LIMIT $2
         )
         UPDATE webhook_queue target
         SET status = 'processing',
             attempts = target.attempts + 1
         FROM account_batches
         WHERE target.id = account_batches.id
         RETURNING target.*`,
        [perAccountLimit, maxTotal]
      );
      return res.rows;
    }

    const data = getFallbackData();
    if (!data.webhook_queue) return [];
    const now = Date.now();
    const cutoffMs = now - (6 * 24 + 23) * 60 * 60 * 1000;
    const perAccountCounts = new Map();
    const claimed = [];
    for (const item of data.webhook_queue) {
      if (claimed.length >= maxTotal) break;
      const dueAt = new Date(item.next_attempt_at).getTime();
      const createdAt = new Date(item.comment_created_at || item.created_at).getTime();
      if (item.status !== "pending" || dueAt > now || createdAt < cutoffMs) continue;
      const currentAccCount = perAccountCounts.get(item.instagram_account_id) || 0;
      if (currentAccCount >= perAccountLimit) continue;
      perAccountCounts.set(item.instagram_account_id, currentAccCount + 1);
      item.status = "processing";
      item.attempts = (item.attempts || 0) + 1;
      claimed.push(item);
    }
    if (claimed.length > 0) saveFallbackData(data);
    return claimed;
  },

  async completeWebhookQueueItem(id) {
    if (!id) return;
    const pool = getPool();
    if (pool) {
      await pool.query(
        `UPDATE webhook_queue SET status = 'completed', last_error = NULL WHERE id = $1`,
        [id]
      );
      return;
    }
    const data = getFallbackData();
    const item = (data.webhook_queue || []).find((q) => q.id === id);
    if (item) {
      item.status = "completed";
      item.last_error = null;
      saveFallbackData(data);
    }
  },

  async rescheduleOrFailWebhookQueueItem(id, { errorMessage = "Transient error", maxAttempts = 3 } = {}) {
    if (!id) return;
    const safeErr = String(errorMessage || "Transient error").slice(0, 500);
    const pool = getPool();
    if (pool) {
      await pool.query(
        `UPDATE webhook_queue
         SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'pending' END,
             last_error = $3,
             next_attempt_at = CASE
               WHEN attempts >= $2 THEN next_attempt_at
               ELSE NOW() + (POWER(2, GREATEST(attempts - 1, 0)) * INTERVAL '1 minute')
             END
         WHERE id = $1`,
        [id, maxAttempts, safeErr]
      );
      return;
    }
    const data = getFallbackData();
    const item = (data.webhook_queue || []).find((q) => q.id === id);
    if (item) {
      item.last_error = safeErr;
      if ((item.attempts || 1) >= maxAttempts) {
        item.status = "failed";
      } else {
        item.status = "pending";
        const delayMs = Math.pow(2, Math.max((item.attempts || 1) - 1, 0)) * 60 * 1000;
        item.next_attempt_at = new Date(Date.now() + delayMs).toISOString();
      }
      saveFallbackData(data);
    }
  },

  async findAutomationExecution(automationId, commentId) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "SELECT * FROM automation_executions WHERE automation_id = $1 AND comment_id = $2 LIMIT 1",
        [automationId, commentId]
      );
      return res.rows[0] || null;
    }
    const data = getFallbackData();
    const executions = data.automation_executions || [];
    return executions.find(
      (e) => e.automation_id === automationId && e.comment_id === commentId
    ) || null;
  },

  async listAutomationExecutions(automationId, { limit = 50 } = {}) {
    const pool = getPool();
    if (pool) {
      const res = await pool.query(
        "SELECT * FROM automation_executions WHERE automation_id = $1 ORDER BY created_at DESC LIMIT $2",
        [automationId, limit]
      );
      return res.rows;
    }
    const data = getFallbackData();
    const executions = (data.automation_executions || []).filter(
      (e) => e.automation_id === automationId
    );
    executions.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return executions.slice(0, limit);
  },

  async incrementAutomationExecution(automationId) {
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      await pool.query(
        `UPDATE automations
         SET execution_count = COALESCE(execution_count, 0) + 1,
             last_executed_at = $1
         WHERE id = $2`,
        [now, automationId]
      );
      return;
    }
    const data = getFallbackData();
    if (!data.automations) return;
    const target = data.automations.find((a) => a.id === automationId);
    if (target) {
      target.execution_count = (target.execution_count || 0) + 1;
      target.last_executed_at = now;
      saveFallbackData(data);
    }
  },

  async recordComment({
    id,
    organizationId,
    instagramAccountId,
    mediaId,
    commentId,
    fromId = null,
    fromUsername = null,
    text = "",
    matchedKeyword = null,
    automationId = null,
    triggerStatus = "received",
  }) {
    const recordId = id || `com_${commentId}`;
    const now = new Date().toISOString();
    const pool = getPool();
    if (pool) {
      try {
        const res = await pool.query(
          `INSERT INTO comments (id, organization_id, instagram_account_id, media_id, comment_id, from_id, from_username, text, matched_keyword, automation_id, trigger_status, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (comment_id) DO UPDATE SET
             matched_keyword = COALESCE($9, comments.matched_keyword),
             automation_id = COALESCE($10, comments.automation_id),
             trigger_status = $11
           RETURNING *`,
          [
            recordId,
            organizationId,
            instagramAccountId || null,
            mediaId || "unknown_media",
            commentId,
            fromId || "unknown_user",
            fromUsername || null,
            text || "",
            matchedKeyword,
            automationId,
            triggerStatus,
            now,
          ]
        );
        return res.rows[0] || null;
      } catch (err) {
        console.warn("[DB] recordComment note:", err.message);
        return null;
      }
    }
    const data = getFallbackData();
    if (!data.comments) data.comments = [];
    const existing = data.comments.find((c) => c.comment_id === commentId);
    if (existing) {
      existing.matched_keyword = matchedKeyword || existing.matched_keyword;
      existing.automation_id = automationId || existing.automation_id;
      existing.trigger_status = triggerStatus;
      saveFallbackData(data);
      return existing;
    }
    const commentRecord = {
      id: recordId,
      organization_id: organizationId,
      instagram_account_id: instagramAccountId,
      media_id: mediaId,
      comment_id: commentId,
      from_id: fromId,
      from_username: fromUsername,
      text,
      matched_keyword: matchedKeyword,
      automation_id: automationId,
      trigger_status: triggerStatus,
      created_at: now,
    };
    data.comments.push(commentRecord);
    saveFallbackData(data);
    return commentRecord;
  },

  // -------------------------------------------------------------
  // Customer Detail Aggregation Repository
  // -------------------------------------------------------------
  async findCustomerDetails(customerId) {
    const user = await this.findUserById(customerId);
    if (!user) return null;

    const orgs = await this.listUserOrganizations(customerId);
    const orgDetails = await Promise.all(
      orgs.map(async (org) => {
        const members = await this.listOrganizationMembers(org.id);
        const automations = await this.listAutomations(org.id);
        return {
          id: org.id,
          name: org.name,
          slug: org.slug,
          role: org.role,
          status: org.status || "active",
          memberCount: members.length,
          members,
          automations,
        };
      })
    );

    const loginHistory = await this.listLoginEvents({ userId: customerId, limit: 10 });
    const errors = await this.listSystemErrors({ customerId, limit: 10 });
    const auditHistory = await this.listAuditLogs({ search: customerId, limit: 10 });

    // Aggregate automations across customer's organizations
    const allAutomations = orgDetails.flatMap((o) => o.automations || []);
    const activeAutomations = allAutomations.filter((a) => a.status === "active");
    const inactiveAutomations = allAutomations.filter((a) => a.status !== "active");

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        auth_provider: user.auth_provider || "email_otp",
        status: user.status,
        email_verified_at: user.email_verified_at,
        is_super_admin: Boolean(user.is_super_admin),
        platform_role: user.platform_role || "customer",
        created_at: user.created_at,
        last_login_at: user.last_login_at || null,
        totalAutomations: allAutomations.length,
        activeAutomations: activeAutomations.length,
        inactiveAutomations: inactiveAutomations.length,
      },
      organizations: orgDetails,
      subscription: {
        planId: "free",
        name: "Free Launch Access",
        status: "active",
        price: "$0 / month",
        accessStatus: "Full Access — No Limitations",
        created_at: user.created_at,
      },
      automations: allAutomations,
      loginHistory,
      errors,
      auditHistory,
    };
  },

  // -------------------------------------------------------------
  // Super Admin Platform Metrics Repository
  // -------------------------------------------------------------
  async getPlatformMetrics() {
    const pool = getPool();
    if (pool) {
      const query = `
        SELECT
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false)::int as total_customers,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false AND (auth_provider = 'email_otp' OR auth_provider = 'email' OR auth_provider IS NULL))::int as customers_via_email_otp,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false AND auth_provider = 'google')::int as customers_via_google,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false AND email_verified_at IS NOT NULL)::int as customers_verified,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false AND status = 'active')::int as active_customers,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = false AND status = 'suspended')::int as suspended_customers,
          (SELECT COUNT(*) FROM users WHERE is_super_admin = true)::int as super_admins_count,
          (SELECT COUNT(*) FROM organizations)::int as total_organizations,
          (SELECT COUNT(DISTINCT organization_id) FROM instagram_accounts WHERE status = 'connected' AND (platform = 'instagram' OR platform IS NULL))::int as customers_with_instagram,
          (SELECT COUNT(DISTINCT organization_id) FROM instagram_accounts WHERE status = 'connected' AND platform = 'facebook')::int as customers_with_facebook,
          (SELECT COUNT(*) FROM instagram_accounts WHERE status = 'connected' AND (platform = 'instagram' OR platform IS NULL))::int as connected_instagram_accounts,
          (SELECT COUNT(*) FROM instagram_accounts WHERE status = 'connected' AND platform = 'facebook')::int as connected_facebook_pages,
          (SELECT COUNT(*) FROM instagram_accounts WHERE status = 'connected')::int as connected_accounts,
          (SELECT COUNT(*) FROM instagram_accounts WHERE status = 'disconnected')::int as disconnected_accounts,
          (SELECT COUNT(*) FROM automations WHERE status = 'active')::int as active_automations,
          (SELECT COUNT(*) FROM automations WHERE (platform = 'instagram' OR platform IS NULL))::int as instagram_automations,
          (SELECT COUNT(*) FROM automations WHERE platform = 'facebook')::int as facebook_automations,
          (SELECT COUNT(*) FROM automations)::int as total_automations,
          (SELECT COUNT(*) FROM captured_leads WHERE (platform = 'instagram' OR platform IS NULL))::int as instagram_leads,
          (SELECT COUNT(*) FROM captured_leads WHERE platform = 'facebook')::int as facebook_leads,
          (SELECT COUNT(*) FROM captured_leads)::int as total_captured_leads,
          (SELECT COUNT(*) FROM conversations)::int as total_conversations,
          (SELECT COUNT(*) FROM comments)::int as total_comments,
          (SELECT COUNT(*) FROM login_events WHERE status = 'success')::int as successful_logins,
          (SELECT COUNT(*) FROM login_events WHERE status = 'failure')::int as failed_logins,
          (SELECT COUNT(*) FROM system_errors WHERE resolved = false)::int as system_errors,
          (SELECT COUNT(*) FROM system_audit_logs)::int as total_audit_logs
      `;
      const res = await pool.query(query);
      const row = res.rows[0];

      const recentUsersRes = await pool.query(
        "SELECT id, name, email, status, auth_provider, email_verified_at, created_at FROM users WHERE is_super_admin = false ORDER BY created_at DESC LIMIT 5"
      );

      const recentConnectionsRes = await pool.query(
        "SELECT id, username, organization_id, status, platform, connected_at FROM instagram_accounts ORDER BY connected_at DESC LIMIT 5"
      );

      return {
        totalCustomers: row.total_customers,
        totalUsers: row.total_customers,
        customersViaEmailOtp: row.customers_via_email_otp,
        customersViaGoogle: row.customers_via_google,
        customersWithVerifiedEmail: row.customers_verified,
        customersWithConnectedInstagram: row.customers_with_instagram,
        customersWithConnectedFacebook: row.customers_with_facebook,
        freeSubscriptions: row.total_customers,
        activeCustomers: row.active_customers,
        activeUsers: row.active_customers,
        suspendedCustomers: row.suspended_customers,
        superAdminsCount: row.super_admins_count,
        totalOrganizations: row.total_organizations,
        connectedAccounts: row.connected_accounts,
        connectedInstagramAccounts: row.connected_instagram_accounts,
        connectedFacebookPages: row.connected_facebook_pages,
        disconnectedAccounts: row.disconnected_accounts,
        totalActiveAutomations: row.active_automations,
        instagramAutomations: row.instagram_automations,
        facebookAutomations: row.facebook_automations,
        totalCreatedAutomations: row.total_automations,
        instagramLeads: row.instagram_leads,
        facebookLeads: row.facebook_leads,
        totalCapturedLeads: row.total_captured_leads,
        totalConversations: row.total_conversations,
        totalComments: row.total_comments,
        successfulLogins: row.successful_logins,
        failedLogins: row.failed_logins,
        systemErrors: row.system_errors,
        totalAuditLogs: row.total_audit_logs,
        recentUsers: recentUsersRes.rows,
        recentConnections: recentConnectionsRes.rows,
      };
    }

    const data = getFallbackData();
    const users = data.users || [];
    const orgs = data.organizations || [];
    const accounts = data.instagram_accounts || [];
    const automations = data.automations || [];
    const leads = data.captured_leads || [];
    const convs = data.conversations || [];
    const comms = data.comments || [];
    const logins = data.login_events || [];
    const sysErrors = data.system_errors || [];

    // Also check local encrypted accounts file if fallback database doesn't have accounts populated
    let liveAccounts = [...accounts];
    try {
      const encryptedPath = path.join(DATA_DIR, "encrypted_accounts.json");
      if (fs.existsSync(encryptedPath)) {
        const rawEncrypted = JSON.parse(fs.readFileSync(encryptedPath, "utf8"));
        if (Array.isArray(rawEncrypted) && rawEncrypted.length > 0) {
          liveAccounts = rawEncrypted;
        }
      }
    } catch {
      // fallback
    }

    const customerUsers = users.filter((u) => !u.is_super_admin);
    const totalCustomers = customerUsers.length;
    const activeCustomers = customerUsers.filter((u) => u.status === "active").length;
    const suspendedCustomers = customerUsers.filter((u) => u.status === "suspended").length;
    const superAdminsCount = users.filter((u) => u.is_super_admin).length;

    const customersViaEmailOtp = customerUsers.filter(
      (u) => !u.auth_provider || u.auth_provider === "email_otp" || u.auth_provider === "email"
    ).length;
    const customersViaGoogle = customerUsers.filter((u) => u.auth_provider === "google").length;
    const customersWithVerifiedEmail = customerUsers.filter((u) => Boolean(u.email_verified_at)).length;

    const connectedAccs = liveAccounts.filter((a) => a.status === "connected");
    const connectedIgAccs = connectedAccs.filter((a) => (a.platform || "instagram") === "instagram");
    const connectedFbPages = connectedAccs.filter((a) => a.platform === "facebook");

    const connectedIgOrgIds = new Set(connectedIgAccs.map((a) => a.organizationId || a.organization_id));
    const connectedFbOrgIds = new Set(connectedFbPages.map((a) => a.organizationId || a.organization_id));
    
    // Find customer users whose organizations have connected accounts
    const members = data.organization_members || [];
    const usersWithIg = new Set();
    const usersWithFb = new Set();
    members.forEach((m) => {
      const orgId = m.organization_id || m.organizationId;
      const uId = m.user_id || m.userId;
      if (connectedIgOrgIds.has(orgId)) {
        usersWithIg.add(uId);
      }
      if (connectedFbOrgIds.has(orgId)) {
        usersWithFb.add(uId);
      }
    });
    const customersWithConnectedInstagram = usersWithIg.size;
    const customersWithConnectedFacebook = usersWithFb.size;

    const recentUsers = customerUsers
      .slice()
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 5)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        auth_provider: u.auth_provider || "email_otp",
        email_verified: Boolean(u.email_verified_at),
        status: u.status,
        created_at: u.created_at,
      }));

    const recentConnections = connectedAccs
      .slice()
      .sort((a, b) => new Date(b.connectedAt || b.connected_at || 0) - new Date(a.connectedAt || a.connected_at || 0))
      .slice(0, 5)
      .map((a) => ({
        id: a.id,
        username: a.username,
        platform: a.platform || "instagram",
        organizationId: a.organizationId || a.organization_id,
        status: a.status,
        connected_at: a.connectedAt || a.connected_at,
      }));

    const instagramAutomations = automations.filter((a) => (a.platform || "instagram") === "instagram").length;
    const facebookAutomations = automations.filter((a) => a.platform === "facebook").length;
    const instagramLeads = leads.filter((l) => (l.platform || "instagram") === "instagram").length;
    const facebookLeads = leads.filter((l) => l.platform === "facebook").length;

    return {
      totalCustomers: totalCustomers || users.length,
      totalUsers: users.length,
      customersViaEmailOtp,
      customersViaGoogle,
      customersWithVerifiedEmail,
      customersWithConnectedInstagram,
      customersWithConnectedFacebook,
      freeSubscriptions: totalCustomers || users.length,
      activeCustomers,
      activeUsers: activeCustomers,
      suspendedCustomers,
      superAdminsCount,
      totalOrganizations: orgs.length,
      connectedAccounts: connectedAccs.length,
      connectedInstagramAccounts: connectedIgAccs.length,
      connectedFacebookPages: connectedFbPages.length,
      disconnectedAccounts: liveAccounts.filter((a) => a.status === "disconnected").length,
      totalActiveAutomations: automations.filter((a) => a.status === "active").length,
      instagramAutomations,
      facebookAutomations,
      totalCreatedAutomations: automations.length,
      instagramLeads,
      facebookLeads,
      totalCapturedLeads: leads.length,
      totalConversations: convs.length,
      totalComments: comms.length,
      successfulLogins: logins.filter((l) => l.status === "success").length,
      failedLogins: logins.filter((l) => l.status === "failure").length,
      systemErrors: sysErrors.filter((e) => !e.resolved).length,
      totalAuditLogs: (data.system_audit_logs || []).length,
      recentUsers,
      recentConnections,
    };
  },
};

