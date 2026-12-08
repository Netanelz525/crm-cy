import { clerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { initDb, sql } from "../../../../../lib/db";
import { oauthAccessSettings } from "../../../../../lib/oauth-access-settings";
import { clientAllowsClass, clientAllowsDeviceName, institutionPolicyForClient } from "../../../../../lib/oauth-access-policy.mjs";

export const runtime = "nodejs";

function result(body, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request) {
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
    const clients = await oauthAccessSettings();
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
      SELECT current_institution, class, full_name
      FROM neon_students
      WHERE primary_email = ${primaryEmail.emailAddress.trim().toLowerCase()}
      LIMIT 2
    `;
    const institution = students.length === 1 ? students[0].current_institution : null;
    if (!institutions.has(institution)) {
      return result({ allowed: false });
    }
    const name = clientAllowsDeviceName(clients, authenticated.clientId)
      ? String(students[0].full_name || "").trim() : "";
    const classCode = clientAllowsClass(clients, authenticated.clientId)
      ? String(students[0].class || "").trim().toUpperCase() : "";
    return result({ allowed: true, institution, subject: user.id, email: primaryEmail.emailAddress,
      ...(name ? { name } : {}),
      ...(/^[A-Z0-9_]{1,32}$/.test(classCode) ? { classCode } : {}) });
  } catch {
    return result({ error: "Access check unavailable" }, 503);
  }
}
