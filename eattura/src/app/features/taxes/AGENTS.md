# Tax forecast

`taxes.component.*` displays newest-first (`nextYear` down to `2016`) tax forecasts, closed-year checks, a collapsed-by-default F24 payment schedule capped at the last 10 years, and ephemeral profile comparisons backed by `TaxStore` and `taxer`. Never persist calculated taxes or comparison profiles.

Show the next estimated F24 payment within 14 calendar days from the saved profile, independently of simulations and filters. Display compensated credits separately from debits.
