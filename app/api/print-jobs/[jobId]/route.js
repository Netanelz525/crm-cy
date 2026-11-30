import { NextResponse } from "next/server";
import { authenticateApiToken, readBearerToken } from "../../../../lib/api-tokens";
import { completePrintJob, failPrintJob } from "../../../../lib/print-jobs";

function clean(value) {
  return String(value || "").trim();
}

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function GET() {
  return NextResponse.json({ error: "queue_disabled" }, { status: 410, headers: { "Retry-After": "86400" } });
}

export async function DELETE(request, { params }) {
  const token = readBearerToken(request);
  const auth = await authenticateApiToken(token, "print:delete");
  if (!auth) return unauthorized();

  try {
    const resolvedParams = await params;
    const jobId = clean(resolvedParams?.jobId);
    const body = await request.json().catch(() => null);
    await completePrintJob(jobId, {
      printedPageCount: body?.printedPageCount || body?.pageCount
    });

    return NextResponse.json({
      resource: "printJob",
      completed: true,
      id: jobId
    });
  } catch (error) {
    return NextResponse.json({ error: error?.message || "Print job delete failed" }, { status: 400 });
  }
}

export async function PATCH(request, { params }) {
  const token = readBearerToken(request);
  const auth = await authenticateApiToken(token, "print:delete");
  if (!auth) return unauthorized();

  try {
    const resolvedParams = await params;
    const jobId = clean(resolvedParams?.jobId);
    const body = await request.json().catch(() => null);
    const status = clean(body?.status).toLowerCase();
    if (status !== "failed") {
      return NextResponse.json({ error: "Unsupported print job status update" }, { status: 400 });
    }
    await failPrintJob(jobId, {
      errorMessage: body?.errorMessage || body?.error || body?.message
    });

    return NextResponse.json({
      resource: "printJob",
      failed: true,
      id: jobId
    });
  } catch (error) {
    return NextResponse.json({ error: error?.message || "Print job status update failed" }, { status: 400 });
  }
}
