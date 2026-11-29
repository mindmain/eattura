# Native commands

- `invoices.rs` owns draft revisions, validation, XML/P7M import and fiscal deduplication. MCP edits preserve the parties. Targeted line edits keep other fields intact and check the draft revision within the transaction.
- `pec.rs` persists a pending attempt before SMTP, uses `PecInboxAdapter` / `MailboxSession` traits for offline testability across `INBOX` and PEC receipt subfolders, preserves IMAP UID cursors across app updates, emits live `pec-sync-progress` / `pec-sync-finished` counters, records PEC transport delivery (`daticert.xml` `accettazione` / `avvenuta-consegna`) separately from SdI `RC` outcomes, and reconciles pending attempts before retrying.
- `clients.rs` and `settings.rs` own the directory, SdI recipient backfill (`0000000` default for non-PA while preserving explicit code/PEC configurations), issuer settings and local `TaxProfileSettings`. `payments.rs`, `taxes.rs` (`taxer` multi-year forecast and ephemeral comparison, never persisted or stored in Protobuf) and `export.rs` handle reporting.
- [drive](drive/AGENTS.md) synchronizes a single structured backup ZIP (`eattura-backup.zip`) on Google Drive.

Register command changes in `../lib.rs` and align Angular IPC contracts.
