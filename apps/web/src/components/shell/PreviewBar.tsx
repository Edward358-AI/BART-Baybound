import { SAMPLE_DATA_ONLY } from "@/lib/sample-mode";

import styles from "./Shell.module.css";

/** Tells every visitor, on every page, that nothing here is live yet (DESIGN.md §10.1). */
export function PreviewBar() {
  if (!SAMPLE_DATA_ONLY) return null;
  return (
    <div className={styles.previewBar} role="note">
      <p className={`container type-small ${styles.previewText}`}>
        Sample data only, not live BART service.
      </p>
    </div>
  );
}
