import type { ReactNode } from "react";

import { ScrollReveal } from "@/components/ui/ScrollReveal";

import styles from "./LegalPage.module.css";

export const SOURCE_REPO_URL = "https://github.com/Edward358-AI/BART-Baybound";
export const ISSUES_URL = `${SOURCE_REPO_URL}/issues`;

export interface LegalSection {
  heading: string;
  body: ReactNode;
}

export interface LegalPageProps {
  title: string;
  updated: string;
  intro: ReactNode;
  sections: readonly LegalSection[];
}

/** Shared layout for /privacy and /terms (DESIGN.md §11.7): title, 68ch body, scroll reveal. */
export function LegalPage({ title, updated, intro, sections }: LegalPageProps) {
  return (
    <div className="container">
      <article className={styles.article}>
        <header className={styles.header}>
          <h1 className="type-title">{title}</h1>
          <p className="type-small">Last updated {updated}</p>
        </header>
        <div className={`type-body ${styles.intro}`}>{intro}</div>
        {sections.map((section) => (
          <ScrollReveal key={section.heading}>
            <section className={styles.section}>
              <h2 className="type-subheading">{section.heading}</h2>
              <div className={`type-body ${styles.body}`}>{section.body}</div>
            </section>
          </ScrollReveal>
        ))}
      </article>
    </div>
  );
}
