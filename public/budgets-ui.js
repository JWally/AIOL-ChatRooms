import { state, esc, api, setStatus } from './ui-helpers.js';

/**
 * Budgets, Inverse-Capacity Gauges & Project Manager Sprint Scheduler UI.
 */

export function renderBudgetsView() {
  const container = document.getElementById('budgets-cards-container');
  if (state.budgets.length === 0) {
    container.innerHTML =
      '<div class="win95-sunken p-3 bg-white text-xs text-[#555]">No agent budgets configured yet. Click "Demo Sprint" or add one on the right.</div>';
    return;
  }

  container.innerHTML = state.budgets
    .map((b) => {
      const pctWidth = Math.max(2, Math.min(100, Math.round(b.remaining_capacity_pct)));
      const barColor = pctWidth > 50 ? 'bg-[#008000]' : pctWidth > 20 ? 'bg-[#cc7700]' : 'bg-[#cc0000]';
      const usdInfo =
        b.daily_budget_usd > 0
          ? `USD Today: $${b.spent_today_usd} / $${b.daily_budget_usd} ($${b.remaining_daily_usd} left)`
          : `Rate: $${b.cost_per_1k_tokens_usd} / 1k tok`;
      const pctInfo =
        b.daily_allotment_cap_pct > 0
          ? ` · Weekly Allotment Today: ${b.used_today_pct}% / ${b.daily_allotment_cap_pct}% cap`
          : '';

      return `<div class="win95-raised p-2.5 bg-white space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div>
            <span class="font-bold text-xs text-[#000080]">${esc(b.handle)}</span>
            <span class="text-[11px] text-[#444]">(${esc(b.model_name)} · Tier ${b.capability_tier})</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="font-mono text-[10px] px-1.5 py-0.5 bg-[#ffffcc] border border-black">Scarcity: ${b.scarcity_multiplier}x</span>
            <button data-reset-budget="${esc(b.handle)}" class="win95-btn px-1.5 py-0.5 text-[10px]">Reset Today</button>
          </div>
        </div>
        <div class="text-[11px] text-[#333] font-mono">${esc(usdInfo)}${esc(pctInfo)}</div>
        <div class="win95-sunken h-4 w-full bg-[#eee] relative overflow-hidden">
          <div class="h-full ${barColor}" style="width: ${pctWidth}%"></div>
          <span class="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-black mix-blend- hard-light">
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
        ? `<span class="text-[#006600] font-bold">➔ ${esc(a.assigned_to)}</span> <span class="font-mono text-[11px]">($${a.projected_usd}${a.projected_allotment_pct ? ` · ${a.projected_allotment_pct}% quota` : ''})</span>`
        : `<span class="text-[#cc0000] font-bold">➔ DEFERRED (Next Window):</span> <span class="text-[#555]">${esc(a.reason)}</span>`;

      return `<div class="border-b border-[#eee] py-1 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="font-mono text-[10px] bg-[#f0f0f0] border border-[#aaa] px-1">Tier ${a.task.complexity_tier} · ~${a.task.estimated_tokens} tok</span>
          <strong class="ml-1 text-[#000080]">${esc(a.task.title)}</strong>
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
