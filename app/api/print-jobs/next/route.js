import { NextResponse } from "next/server";

// Legacy workers must stop polling. New work is pushed directly to the print API.
export async function GET() {
  return NextResponse.json({ error: "queue_disabled", message: "Disable the legacy print queue worker; printing now uses direct API delivery." },
    { status: 410, headers: { "Retry-After": "86400", "Cache-Control": "public, max-age=86400" } });
}
