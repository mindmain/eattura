# Frontend stores

Use signal stores for invoices, clients, settings and ephemeral tax forecasts (`tax.store.ts`). Refresh shared state after mutations. Keep PEC polling bounded and avoid overlapping refresh operations.
