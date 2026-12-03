import { ERROR_COPY } from "@tidebound/bart-ui";
import Link from "next/link";

import { AppShell } from "@/components/shell/AppShell";

export default function NotFound() {
  return (
    <AppShell>
      <div
        className="container"
        style={{
          paddingTop: "64px",
          display: "flex",
          flexDirection: "column",
          gap: "16px",
          maxWidth: "68ch",
          marginInline: "unset",
        }}
      >
        <h1 className="type-title">{ERROR_COPY.notFound}</h1>
        <div style={{ display: "flex", gap: "20px", flexWrap: "wrap" }}>
          <Link href="/departures" className="type-body hairline-link">
            Departures
          </Link>
          <Link href="/plan" className="type-body hairline-link">
            Plan a trip
          </Link>
        </div>
      </div>
    </AppShell>
  );
}
