import { NextResponse } from "next/server";
import { canUseAnnouncementTemplate, getAnnouncementById, getAnnouncementTemplateById } from "../../../../../lib/announcements";
import { renderAnnouncementDocx } from "../../../../../lib/announcement-pdf";
import { getCurrentAppUser } from "../../../../../lib/rbac";

export const runtime = "nodejs";

function clean(value) {
  return String(value || "").trim();
}

function fileName(value) {
  return clean(value)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "announcement";
}

function contentDisposition(filename) {
  const fallback = "announcement.docx";
  return "attachment; filename=\"" + fallback.replace(/"/g, "_") + "\"; filename*=UTF-8''" + encodeURIComponent(filename);
}

export async function GET(_request, { params }) {
  const user = await getCurrentAppUser();
  if (!user || !user.can_use_announcement_templates) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const resolvedParams = await params;
  const announcement = await getAnnouncementById(resolvedParams?.id);
  if (!announcement) return NextResponse.json({ error: "Announcement not found" }, { status: 404 });
  const template = await getAnnouncementTemplateById(announcement.templateId);
  if (!template || !canUseAnnouncementTemplate(user, template)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!template.docxObjectKey) return NextResponse.json({ error: "No Word template is attached" }, { status: 404 });

  try {
    const rendered = await renderAnnouncementDocx({ announcement, template, preserveSections: true });
    return new NextResponse(rendered, {
      status: 200,
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "content-disposition": contentDisposition(fileName(announcement.title) + ".docx")
      }
    });
  } catch (error) {
    return NextResponse.json({ error: error?.message || "DOCX generation failed" }, { status: 500 });
  }
}
