import { clerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { initDb, sql } from "../../../../../lib/db";
import { institutionPolicyForClient } from "../../../../../lib/oauth-access-policy.mjs";

export const runtime = "nodejs";

function result(body, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request) {
  const clients = process.env.CRM_OAUTH_ACCESS_CLIENTS;
  if (!clients) return result({ error: "Integration unavailable" }, 503);
  if (!/^Bearer \S+$/i.test(request.headers.get("authorization") || "")) {
    return result({ error: "Unauthorized" }, 401);
  }

  try {
    const clerk = await clerkClient();
    const authenticated = (await clerk.authenticateRequest(request, {
      acceptsToken: "oauth_token"
    })).toAuth();
    if (authenticated.tokenType !== "oauth_token" || !authenticated.isAuthenticated) {
      return result({ error: "Unauthorized" }, 401);
    }
    const institutions = institutionPolicyForClient(clients, authenticated.clientId);
    if (!institutions || !authenticated.scopes.includes("crm:access:read")) {
      return result({ error: "Forbidden" }, 403);
    }

    const user = await clerk.users.getUser(authenticated.userId);
    const primaryEmail = user.emailAddresses.find(address => address.id === user.primaryEmailAddressId);
    if (user.banned || user.locked || user.deprovisioned || !primaryEmail || primaryEmail.verification?.status !== "verified") {
      return result({ allowed: false });
    }

    await initDb();
    const students = await sql`
      SELECT current_institution
      FROM neon_students
      WHERE primary_email = ${primaryEmail.emailAddress.trim().toLowerCase()}
      LIMIT 2
    `;
    const institution = students.length === 1 ? students[0].current_institution : null;
    if (!institutions.has(institution)) {
      return result({ allowed: false });
    }
    return result({ allowed: true, institution, subject: user.id, email: primaryEmail.emailAddress });
  } catch {
    return result({ error: "Access check unavailable" }, 503);
  }
}
