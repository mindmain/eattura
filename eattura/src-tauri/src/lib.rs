#![forbid(unsafe_code)]

mod app_log;
mod commands;
mod error;
mod mcp;
mod pec;
mod state;
mod storage;

use std::path::Path;
use tauri::{Emitter, Manager};

use app_log::{AppLog, LogLevel};
use state::TauriState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp-stdio")) {
        if mcp::bridge::run().is_err() {
            eprintln!(
                "MCP unavailable. Open Eattura, keep it running and reconnect the MCP client."
            );
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Resolve ~/.eattura in the user's home directory so invoice data
            // persists across application uninstalls and updates.
            let data_dir = app.path().home_dir()?.join(".eattura");
            std::fs::create_dir_all(&data_dir)?;
            app.manage(storage::lock_archive(&data_dir)?);
            migrate_data_directory(app, &data_dir);
            let log = AppLog::open(data_dir.join("logs")).unwrap_or_else(|error| {
                let log = AppLog::memory();
                log.record(
                    LogLevel::Warn,
                    "app",
                    &format!("Persistent logging unavailable: {error}"),
                );
                log
            });
            log.record(
                LogLevel::Info,
                "app",
                &format!("Eattura {} started", app.package_info().version),
            );
            app.manage(log.clone());

            let store =
                storage::FileStore::open(data_dir.join("eattura.json")).inspect_err(|error| {
                    log.record(LogLevel::Error, "storage", error);
                })?;

            app.manage(TauriState {
                store: store.clone(),
            });

            let handle = app.handle().clone();
            let event_log = log.clone();
            app.manage(mcp::start(
                store.clone(),
                log.clone(),
                &data_dir,
                std::sync::Arc::new(move |id, previous_id| {
                    let draft = serde_json::json!({"id": id, "previousId": previous_id});
                    if let Err(error) = handle.emit("mcp-draft-saved", draft) {
                        event_log.record(
                            LogLevel::Warn,
                            "mcp",
                            &format!("Unable to notify the app about a saved draft: {error}"),
                        );
                    }
                }),
            ));

            // Backfill missing client recipient codes from archived XML headers on startup.
            let backfill_store = store.clone();
            let backfill_log = log.clone();
            tauri::async_runtime::spawn(async move {
                match commands::clients::backfill_client_destinations(&backfill_store).await {
                    Ok(count) if count > 0 => backfill_log.record(
                        LogLevel::Info,
                        "storage",
                        &format!("Backfilled SDI destination codes for {count} client(s)"),
                    ),
                    Ok(_) => {}
                    Err(error) => backfill_log.record(
                        LogLevel::Warn,
                        "storage",
                        &format!("Unable to backfill client SDI destination codes: {error}"),
                    ),
                }
            });

            // Background PEC cron: periodically poll the inbox for SDI
            // notifications. No-op while PEC is not configured.
            spawn_pec_cron(store.clone(), log.clone(), app.handle().clone());

            // Google Drive backup worker is temporarily disabled until embedded
            // 1-click Desktop OAuth credentials are configured.
            if GOOGLE_DRIVE_ENABLED {
                spawn_drive_worker(store, log, app.handle().clone());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            mcp::get_mcp_status,
            mcp::get_mcp_client_config,
            mcp::clients::scan_mcp_clients,
            mcp::clients::install_mcp_client,
            app_log::get_app_logs,
            app_log::write_app_log,
            app_log::open_app_log_directory,
            commands::invoices::list_invoices,
            commands::invoices::get_invoice,
            commands::invoices::create_invoice,
            commands::invoices::update_invoice,
            commands::invoices::delete_invoice,
            commands::invoices::set_invoice_status,
            commands::invoices::next_invoice_number,
            commands::invoices::validate_invoice,
            commands::invoices::export_invoice_xml,
            commands::invoices::get_invoice_xml,
            commands::invoices::render_invoice_pdf,
            commands::invoices::save_invoice_document,
            commands::invoices::verify_p7m_signature,
            commands::invoices::import_invoice_xml,
            commands::invoices::import_invoices_from_dir,
            commands::invoices::rectify_rejected_invoice,
            commands::invoices::generate_autofattura_draft,
            commands::invoices::export_attachment_to_file,
            commands::pec::import_sdi_receipt,
            commands::clients::list_clients,
            commands::clients::get_client,
            commands::clients::create_client,
            commands::clients::update_client,
            commands::clients::delete_client,
            commands::clients::lookup_vat_vies,
            commands::drive::get_drive_status,
            commands::drive::connect_drive,
            commands::drive::disconnect_drive,
            commands::drive::sync_drive,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::get_data_directory,
            commands::settings::open_data_directory,
            commands::pec::set_pec_password,
            commands::pec::send_invoice_pec,
            commands::pec::resolve_pec_attempt,
            commands::pec::sync_pec,
            commands::pec::pec_sync_status,
            commands::export::export_accountant_package,
            commands::export::export_accountant_csv,
            commands::export::export_agid_preservation_package,
            commands::export::verify_agid_preservation_package,
            commands::payments::get_payment_schedule,
            commands::payments::register_invoice_payment,
            commands::payments::get_invoice_payment_history,
            commands::payments::calculate_iva_liquidation,
            commands::taxes::calculate_tax_forecast,
            commands::taxes::list_ateco_activities,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|error| {
            eprintln!("Error while running Eattura: {error}");
            std::process::exit(1);
        });
}

/// Feature gate for Google Drive automatic backup until 1-click OAuth is enabled.
const GOOGLE_DRIVE_ENABLED: bool = false;
/// Interval between automatic PEC inbox polls.
const PEC_CRON_INTERVAL_SECS: i64 = 300;
/// Interval between automatic Google Drive backup checks.
const DRIVE_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(300);
/// Coalescing window after local edits before uploading a Google Drive backup.
const DRIVE_DEBOUNCE_DELAY: std::time::Duration = std::time::Duration::from_secs(2);

fn spawn_drive_worker(store: storage::FileStore, log: AppLog, app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Clear any startup backfill notification before the initial sync cycle runs.
        let _ = store.take_backup_pending();
        commands::drive::run_background_sync(&store, &log, &app).await;

        let mut ticker = tokio::time::interval(DRIVE_POLL_INTERVAL);
        // Consume the immediate first tick since we just ran the startup check.
        ticker.tick().await;

        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if !store.is_backup_batch_active() {
                        let _ = store.take_backup_pending();
                        commands::drive::run_background_sync(&store, &log, &app).await;
                    }
                }
                () = store.wait_for_backup_change() => {
                    tokio::time::sleep(DRIVE_DEBOUNCE_DELAY).await;
                    while store.is_backup_batch_active() {
                        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    }
                    if store.take_backup_pending() {
                        commands::drive::run_background_sync(&store, &log, &app).await;
                    }
                }
            }
        }
    });
}

/// Spawn a background task that periodically syncs the PEC inbox.
///
/// Each tick calls the same routine as the `sync_pec` command. When PEC is not
/// configured (no settings or no keyring password) the run returns an error
/// that is logged and ignored, so the cron is effectively off until set up.
fn spawn_pec_cron(store: storage::FileStore, log: AppLog, app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        log.record(
            LogLevel::Info,
            "pec",
            "PEC scheduler started; checking configuration",
        );
        let event_sink = commands::pec::tauri_pec_event_sink(app);
        let mut last_failed_at = 0_i64;
        loop {
            let now = chrono::Utc::now().timestamp();
            let due = match commands::pec::sync_status_store(&store).await {
                Ok(status) => status.configured && status.next_sync_at <= now * 1000,
                Err(error) => {
                    if now - last_failed_at >= PEC_CRON_INTERVAL_SECS {
                        log.record(
                            LogLevel::Error,
                            "pec",
                            &format!("Unable to read PEC schedule: {error}"),
                        );
                        last_failed_at = now;
                    }
                    false
                }
            };
            if due
                && now - last_failed_at >= PEC_CRON_INTERVAL_SECS
                && commands::pec::run_sync_with_events(&store, &log, Some(&event_sink))
                    .await
                    .is_err()
            {
                last_failed_at = chrono::Utc::now().timestamp();
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        }
    });
}

/// Copy legacy data before opening the archive, with its exclusive lock held.
fn migrate_data_directory<R: tauri::Runtime>(app: &tauri::App<R>, target_dir: &Path) {
    if let Ok(old_dir) = app.path().app_data_dir()
        && (old_dir.join("index.json").exists() || old_dir.join("eattura.json").exists())
        && !target_dir.join("index.json").exists()
        && !target_dir.join("eattura.json").exists()
    {
        let _ = copy_directory_contents(&old_dir, target_dir);
    }
}

/// Recursively copy all files and subdirectories from `from` into `to`.
fn copy_directory_contents(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return Ok(());
    }
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_name() == "archive.lock" {
            continue;
        }
        if entry.file_type()?.is_dir() {
            std::fs::create_dir_all(&target)?;
            copy_directory_contents(&entry.path(), &target)?;
        } else {
            let _ = std::fs::copy(entry.path(), &target);
        }
    }
    Ok(())
}
