# Invoice review

Show actual XML destination, SdI filename (`<IdPaese><IdCodice>_<ProgressivoInvio>.xml` / `.pdf` for XML and courtesy PDF downloads) and line periods. Return a validated or `NS`-discarded invoice to draft before edits, keeping post-delivery PA refusals (`NE EC02`) distinct and locked. Keep PEC transmission manual and resolve pending attempts before allowing retries or status changes.

Keep the back action to the left of the invoice status and the invoice number in the window breadcrumbs. Preview the archived or pending XML as formatted text and render courtesy PDFs offline. Save the original document through the native Save As dialog from the preview footer.
