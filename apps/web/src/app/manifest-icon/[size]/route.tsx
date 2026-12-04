import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";

import { AppIconGraphic } from "@/lib/app-icon-svg";

export const dynamic = "force-static";

const ALLOWED_SIZES = new Set([192, 512]);

export function generateStaticParams() {
  return [{ size: "192" }, { size: "512" }];
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ size: string }> },
): Promise<Response> {
  const { size } = await context.params;
  const px = Number(size);
  if (!ALLOWED_SIZES.has(px)) {
    return new Response("Not found", { status: 404 });
  }
  return new ImageResponse(<AppIconGraphic size={px} rounded={false} />, {
    width: px,
    height: px,
  });
}
