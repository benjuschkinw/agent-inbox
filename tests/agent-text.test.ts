import { describe, expect, it } from "vitest";
import { agentText } from "../src/ui";

describe("agentText", () => {
  it("renders each line as its own paragraph and escapes it", () => {
    expect(agentText("Erster Punkt.\nZweiter <b>Punkt</b>.")).toBe(
      '<div class="text"><p>Erster Punkt.</p><p>Zweiter &#60;b&#62;Punkt&#60;/b&#62;.</p></div>',
    );
  });

  it("turns dash and bullet lines into a list and skips blank lines", () => {
    expect(agentText("Stand:\n\n- Termin um 14:00 Uhr\n• Anmeldung bis heute\nDanach: nichts senden.")).toBe(
      '<div class="text"><p>Stand:</p><ul><li>Termin um 14:00 Uhr</li><li>Anmeldung bis heute</li></ul><p>Danach: nichts senden.</p></div>',
    );
  });

  it("keeps a single paragraph and a hyphenated word intact", () => {
    expect(agentText("Studienfinanzierungs-Gesellschaft -5 Grad")).toBe(
      '<div class="text"><p>Studienfinanzierungs-Gesellschaft -5 Grad</p></div>',
    );
  });
});

describe("agentText performance", () => {
  it("handles long adversarial bullet lines quickly", () => {
    const evil = "- " + " ".repeat(50_000) + " x";
    const start = Date.now();
    agentText(evil);
    expect(Date.now() - start).toBeLessThan(200);
  });
});
