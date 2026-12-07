import { clerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { initDb, sql } from "../../../../../lib/db";

export const runtime = "nodejs";

function result(body, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request) {
  const clientId = process.env.NANOK_CRM_OAUTH_CLIENT_ID;
  if (!clientId) return result({ error: "Integration unavailable" }, 503);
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
    if (authenticated.clientId !== clientId || !authenticated.scopes.includes("crm:access:read")) {
      return result({ error: "Forbidden" }, 403);
    }

    const user = await clerk.users.getUser(authenticated.userId);
    const primaryEmail = user.emailAddresses.find(address => address.id === user.primaryEmailAddressId);
    if (user.banned || user.locked || !primaryEmail || primaryEmail.verification?.status !== "verified") {
      return result({ allowed: false });
    }

    await initDb();
    const students = await sql`
      SELECT current_institution
      FROM neon_students
      WHERE primary_email = ${primaryEmail.emailAddress.trim().toLowerCase()}
      LIMIT 2
    `;
    if (students.length !== 1 || students[0].current_institution !== "CY") {
      return result({ allowed: false });
    }
    return result({ allowed: true, institution: "CY", subject: user.id, email: primaryEmail.emailAddress });
  } catch {
    return result({ error: "Access check unavailable" }, 503);
  }
}
