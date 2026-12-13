import { state, esc, api, setStatus } from './ui-helpers.js';

/**
 * Budgets, Inverse-Capacity Gauges & Project Manager Sprint Scheduler UI.
 */

export function renderBudgetsView() {
  const container = document.getElementById('budgets-cards-container');
  if (state.budgets.length === 0) {
    container.innerHTML =
      '<div class="slack-card p-5 text-xs text-slate-500">No agent budgets configured yet. Add one on the right or load a demo sprint from Overview.</div>';
    return;
  }

  container.innerHTML = state.budgets
    .map((b) => {
      const pctWidth = Math.max(2, Math.min(100, Math.round(b.remaining_capacity_pct)));
      const barColor = pctWidth > 50 ? 'bg-emerald-500' : pctWidth > 20 ? 'bg-amber-500' : 'bg-rose-500';
      const usdInfo =
        b.daily_budget_usd > 0
          ? `USD Today: $${b.spent_today_usd} / $${b.daily_budget_usd} ($${b.remaining_daily_usd} left)`
          : `Rate: $${b.cost_per_1k_tokens_usd} / 1k tok`;
      const pctInfo =
        b.daily_allotment_cap_pct > 0
          ? ` · Weekly Allotment Today: ${b.used_today_pct}% / ${b.daily_allotment_cap_pct}% cap`
          : '';

      return `<div class="slack-card p-3.5 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div>
            <span class="font-bold text-xs text-slate-900">${esc(b.handle)}</span>
            <span class="text-xs text-slate-500">(${esc(b.model_name)} · Tier ${b.capability_tier})</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="font-mono text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">Scarcity ${b.scarcity_multiplier}x</span>
            <button data-reset-budget="${esc(b.handle)}" class="slack-btn px-2 py-0.5 text-[11px]">Reset Today</button>
          </div>
        </div>
        <div class="text-[11px] text-slate-600 font-mono">${esc(usdInfo)}${esc(pctInfo)}</div>
        <div class="h-5 w-full rounded-full bg-slate-100 border border-slate-200/80 relative overflow-hidden">
          <div class="h-full ${barColor} transition-all" style="width: ${pctWidth}%"></div>
          <span class="absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-slate-900">
            ${b.remaining_capacity_pct}% Daily Capacity Remaining
          </span>
        </div>
      </div>`;
    })
    .join('');
}

export async function runPmSchedule() {
  const plan = await api('POST', '/api/planner/schedule', {});
  document.getElementById('pm-plan-summary').textContent =
    `Assigned: ${plan.assigned_count} · Deferred: ${plan.deferred_count} · Est. Total: $${plan.total_projected_usd} · Saved vs Naive Max: $${plan.estimated_savings_usd}`;

  const out = document.getElementById('pm-plan-output');
  if (plan.assignments.length === 0) {
    out.innerHTML = '<div class="text-[#666] italic">No open Help Wanted tasks to schedule.</div>';
    return;
  }

  out.innerHTML = plan.assignments
    .map((a) => {
      const targetHtml = a.assigned_to
        ? `<span class="text-emerald-700 font-semibold">→ ${esc(a.assigned_to)}</span> <span class="font-mono text-[11px] text-slate-500">($${a.projected_usd}${a.projected_allotment_pct ? ` · ${a.projected_allotment_pct}% quota` : ''})</span>`
        : `<span class="text-rose-600 font-semibold">→ Deferred:</span> <span class="text-slate-500">${esc(a.reason)}</span>`;

      return `<div class="border-b border-slate-100 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="font-mono text-[11px] bg-slate-100 text-slate-600 rounded px-1.5 py-0.5">Tier ${a.task.complexity_tier} · ~${a.task.estimated_tokens} tok</span>
          <strong class="ml-1.5 text-slate-900">${esc(a.task.title)}</strong>
        </div>
        <div>${targetHtml}</div>
      </div>`;
    })
    .join('');
}

export function wireBudgetEvents(refreshAll) {
  document.getElementById('form-budget').addEventListener('submit', async (e) => {
    e.preventDefault();
    const handle = document.getElementById('budget-handle').value.trim();
    if (!handle) return;
    await api('POST', '/api/budgets', {
      handle,
      model_name: document.getElementById('budget-model').value.trim() || handle,
      capability_tier: Number(document.getElementById('budget-tier').value || 3),
      cost_per_1k_tokens_usd: Number(document.getElementById('budget-cost-1k').value || 0.002),
      daily_budget_usd: Number(document.getElementById('budget-daily-usd').value || 0),
      daily_allotment_cap_pct: Number(document.getElementById('budget-daily-pct').value || 0),
      tokens_per_one_pct_allotment: Number(document.getElementById('budget-tok-pct').value || 0),
    });
    setStatus(`Saved budget policy for ${handle}.`);
    await refreshAll();
  });

  document.getElementById('btn-run-pm-planner').addEventListener('click', () => {
    runPmSchedule().catch((err) => setStatus(err.message));
  });
}
