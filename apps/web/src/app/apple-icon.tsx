import { ImageResponse } from "next/og";

import { AppIconGraphic } from "@/lib/app-icon-svg";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<AppIconGraphic size={180} rounded={false} />, size);
}
