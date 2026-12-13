"use client";

import { useEffect, useState } from "react";
import { getBacktest, getBaselines } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { fmtPct } from "@/lib/format";
import { PencilCircle } from "@/components/press/PencilCircle";
import { SourceBadge } from "@/components/SourceBadge";
import { ErrorState, Loading } from "@/components/States";

/**
 * "What a wrong 15 s costs": the backtest rates turned into money for one label.
 * Every rate comes from /backtest + /backtest/baselines (same songs, same hit rule). The budget
 * inputs are the audience's own numbers; nothing here is a forecast.
 */
export default function ImpactPage() {
  const bt = useLoad(getBacktest, []);
  const base = useLoad(getBaselines, []);
  // Raw strings while typing (clamping per keystroke turned "20" into "120"); clamped when used and on blur.
  const [releasesRaw, setReleasesRaw] = useState("8");
  const [budgetRaw, setBudgetRaw] = useState("5000");
  const releases = Math.min(500, Math.max(1, Math.round(Number(releasesRaw)) || 1));
  const budget = Math.max(0, Number(budgetRaw) || 0);

  useEffect(() => {
    document.title = "What a wrong hook costs — Hook Engine";
  }, []);

  if (bt.status === "loading" || base.status === "loading") return <main><Loading what="Loading the results" /></main>;
  if (bt.status === "error") return <main><ErrorState message={bt.error} onRetry={bt.retry} /></main>;

  const b = bt.value.data;
  const rule = base.status === "ok" ? base.value.data.firstChorus : null;
  const spend = releases * budget;
  const eur = (x: number) => `€${Math.round(x).toLocaleString("en").replace(/,/g, " ")}`;
  const rows: { k: string; label: string; how: string; p: number | null }[] = [
    { k: "rule", label: "The usual pick", how: "one guess, first chorus ~0:40", p: rule },
    { k: "one", label: "Hook Engine", how: "our #1 pick", p: b.top1 },
    { k: "three", label: "Hook Engine × 3", how: "post our top 3 as variants", p: b.top3 },
  ];

  return (
    <main className="wrap impact">
      <SourceBadge source={bt.value.source} sample={bt.value.sample} />
      <p className="eyebrow">Impact · for one label</p>
      <h1>
        What a wrong <PencilCircle delay="400ms">15&nbsp;s</PencilCircle> costs
      </h1>
      <p className="lede">If the clip you push isn’t the moment fans replay, the promo budget behind it works against you.</p>

      <form className="impact-inputs" onSubmit={(e) => e.preventDefault()}>
        <label>
          <span className="eyebrow">Releases a month</span>
          <input type="number" min={1} max={500} value={releasesRaw} onChange={(e) => setReleasesRaw(e.target.value)} onBlur={() => setReleasesRaw(String(releases))} />
        </label>
        <label>
          <span className="eyebrow">Promo budget per release (€)</span>
          <input type="number" min={0} step={500} value={budgetRaw} onChange={(e) => setBudgetRaw(e.target.value)} onBlur={() => setBudgetRaw(String(budget))} />
        </label>
        <p className="impact-total">
          <span className="eyebrow">On the line every month</span>
          <b>{eur(spend)}</b>
        </p>
      </form>

      <ol className="impact-rows">
        {rows.map((r) =>
          r.p === null ? null : (
            <li key={r.k} data-k={r.k}>
              <div>
                <p className="impact-label">{r.label}</p>
                <p className="proof-note">{r.how}</p>
              </div>
              <p className="impact-rate">
                <b>{fmtPct(r.p)}</b>
                <span>finds the fans’ moment</span>
              </p>
              <p className="impact-waste">
                <b>{eur(spend * (1 - r.p))}</b>
                <span>a month behind the wrong 15 s</span>
              </p>
            </li>
          )
        )}
      </ol>

      <p className="proof-note impact-foot">
        Rates: backtest on {b.n} Global Records songs, each scored by a model that never saw it; a pick counts when it lands on the fans’ “most replayed”
        15 s. Illustrative: assumes the whole budget rides on the posted clip.
      </p>
    </main>
  );
}
