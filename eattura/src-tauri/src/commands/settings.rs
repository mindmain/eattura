use serde::{Deserialize, Serialize};

use crate::state::TauriState;

/// Application settings stored locally.
///
/// Contains the user's company information (used as default cedente in invoices),
/// PEC credentials for SDI communication, and the local tax simulation profile.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct AppSettings {
    /// Company info (default invoice issuer).
    pub company: Option<CompanySettings>,
    /// PEC credentials for SDI.
    pub pec: Option<PecSettings>,
    /// Local taxpayer profile used for on-demand tax forecasts and comparisons.
    #[serde(default)]
    pub tax_profile: Option<TaxProfileSettings>,
}

const fn default_true() -> bool {
    true
}

fn default_tax_regime() -> String {
    "flat_rate".to_string()
}

fn default_activity_sector() -> String {
    "professional".to_string()
}

fn default_social_security_fund() -> String {
    "inps_separate".to_string()
}

fn default_inps_discount() -> String {
    "none".to_string()
}

fn default_vat_periodicity() -> String {
    "exempt".to_string()
}

/// Taxpayer profile stored locally in `AppSettings` (never in Protobuf).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxProfileSettings {
    /// `"flat_rate"` (Regime Forfettario) or `"ordinary"` (Regime Ordinario IRPEF).
    #[serde(default = "default_tax_regime")]
    pub regime: String,
    /// Official ATECO 2025 code selected in the local profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ateco_code: Option<String>,
    /// Legacy sector key under `flat_rate` when no ATECO code was selected.
    #[serde(default = "default_activity_sector")]
    pub activity_sector: String,
    /// Custom profitability percentage (`0..=100`) when `activity_sector == "custom"`.
    #[serde(default)]
    pub custom_profitability_percent: Option<f64>,
    /// 5% startup substitute rate flag under `flat_rate`.
    #[serde(default)]
    pub startup: bool,
    /// Optional calendar year the business started (5-year startup window check).
    #[serde(default)]
    pub activity_start_year: Option<i32>,
    /// Enrolled social-security fund (`"inps_separate"`, `"inps_merchants"`, `"inps_artisans"`, Casse, or `"none"`).
    #[serde(default = "default_social_security_fund")]
    pub social_security_fund: String,
    /// Mutually exclusive INPS IVS discount (`"none"`, `"flat_rate_35_percent"`, `"senior_over_65_fifty_percent"`, `"first_enrollment_2025_fifty_percent"`).
    #[serde(default = "default_inps_discount")]
    pub inps_discount: String,
    /// Reduced 24% INPS Gestione Separata rate (concurrent mandatory coverage or pensioner).
    #[serde(default)]
    pub other_mandatory_coverage: bool,
    /// Contribution seniority prior to 1996.
    #[serde(default)]
    pub pre_1996_seniority: bool,
    /// Subject to ISA (`50% / 50%` June/November advance split).
    #[serde(default)]
    pub isa_subject: bool,
    /// Periodic VAT liquidation regime (`"exempt"`, `"monthly"`, `"quarterly_by_option"`).
    #[serde(default = "default_vat_periodicity")]
    pub vat_periodicity: String,
    /// Automatically deduct mandatory social-security contributions paid in cash across years.
    #[serde(default = "default_true")]
    pub auto_deduct_social_security: bool,
}

impl Default for TaxProfileSettings {
    fn default() -> Self {
        Self {
            regime: default_tax_regime(),
            ateco_code: None,
            activity_sector: default_activity_sector(),
            custom_profitability_percent: None,
            startup: false,
            activity_start_year: None,
            social_security_fund: default_social_security_fund(),
            inps_discount: default_inps_discount(),
            other_mandatory_coverage: false,
            pre_1996_seniority: false,
            isa_subject: true,
            vat_periodicity: default_vat_periodicity(),
            auto_deduct_social_security: true,
        }
    }
}

/// Company information used as default cedente (invoice issuer).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompanySettings {
    pub denominazione: Option<String>,
    pub nome: Option<String>,
    pub cognome: Option<String>,
    pub id_paese: String,
    pub id_codice: String,
    pub codice_fiscale: Option<String>,
    pub regime_fiscale: String,
    pub indirizzo: String,
    pub numero_civico: Option<String>,
    pub cap: String,
    pub comune: String,
    pub provincia: Option<String>,
    pub nazione: String,
    pub telefono: Option<String>,
    pub email: Option<String>,
    pub pec: Option<String>,
}

/// PEC (Certified Email) configuration for SDI communication.
#[derive(Debug, Serialize, Deserialize)]
pub struct PecSettings {
    /// PEC email address.
    pub email: String,
    /// IMAP server hostname.
    pub imap_host: String,
    /// IMAP server port (usually 993 for IMAPS).
    pub imap_port: u16,
    /// SMTP server hostname.
    pub smtp_host: String,
    /// SMTP server port (usually 465 for SMTPS).
    pub smtp_port: u16,
    /// SDI PEC address assigned to this sender after the first reply.
    #[serde(default)]
    pub sdi_address: Option<String>,
}

impl PecSettings {
    pub fn sdi_recipient(&self) -> &str {
        self.sdi_address
            .as_deref()
            .map(str::trim)
            .filter(|address| !address.is_empty())
            .unwrap_or(common::pec::SDI_PEC_ADDRESS)
    }
}

/// Get current application settings.
///
/// Reads from the settings record in the local file store.
/// Returns default empty settings if no entry exists yet.
#[tauri::command]
pub async fn get_settings(state: tauri::State<'_, TauriState>) -> Result<AppSettings, String> {
    get_settings_store(&state.store).await
}

pub async fn get_settings_store(store: &crate::storage::FileStore) -> Result<AppSettings, String> {
    let row = store
        .read("settings", "settings", vec![], "")
        .await
        .fetch_optional()
        .await
        .map_err(|e| e.to_string())?;

    match row {
        Some(row) => {
            let json: String = row.get("value");
            serde_json::from_str(&json).map_err(|e| e.to_string())
        }
        None => Ok(AppSettings::default()),
    }
}

/// Update application settings.
///
/// Serializes the settings to JSON and persists them using a file snapshot.
#[tauri::command]
pub async fn update_settings(
    state: tauri::State<'_, TauriState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    update_settings_store(&state.store, settings).await
}

pub async fn update_settings_store(
    store: &crate::storage::FileStore,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    if let Some(profile) = &mut settings.tax_profile
        && let Some(code) = profile.ateco_code.as_deref()
    {
        let entry = super::taxes::operational_ateco(code)
            .ok_or("Seleziona un codice ATECO 2025 completo dal catalogo.")?;
        profile.ateco_code = Some(entry.code.into());
    }
    let mut tx = store.begin().await?;
    if let Some(company) = &settings.company
        && company.id_paese.trim().eq_ignore_ascii_case("IT")
    {
        // A PEC-only update can carry the same legacy issuer data.
        let previous = tx
            .read("settings", "settings", vec![], "")
            .fetch_optional()
            .await?
            .map(|row| serde_json::from_str::<AppSettings>(&row.get::<String>("value")))
            .transpose()
            .map_err(|error| error.to_string())?
            .and_then(|settings| settings.company);
        if !previous.as_ref().is_some_and(|previous| {
            previous.id_paese == company.id_paese
                && previous.id_codice == company.id_codice
                && previous.codice_fiscale == company.codice_fiscale
        }) {
            super::clients::validate_italian_tax_fields(
                Some(&company.id_codice),
                company.codice_fiscale.as_deref().filter(|value| !value.is_empty()),
            )?;
        }
    }
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    let existing = if let Some(company) = &settings.company
        && !company.id_codice.trim().is_empty()
    {
        tx.read(
            "clients",
            "tax_identity",
            vec![
                serde_json::json!(&company.id_paese),
                serde_json::json!(&company.id_codice),
            ],
            "",
        )
        .fetch_optional()
        .await?
    } else {
        None
    };
    tx.insert(
        "settings",
        serde_json::json!({"key": "app_settings", "value": &json}),
    )
    .await
    .map_err(|e| e.to_string())?;

    // Maintain the company profile in the clients directory so it is directly
    // selectable and referentiable as a cedente in invoices.
    if let Some(company) = &settings.company
        && !company.id_codice.trim().is_empty()
    {
        let client_id = crate::storage::digest::client_id(&company.id_paese, &company.id_codice)?;
        if let Some(row) = existing {
            let id: String = row.get("id");
            let preserved_cd = crate::commands::clients::normalize_recipient_code(
                row.get::<Option<String>>("codice_destinatario").as_deref(),
            )
            .unwrap_or_else(|| "0000000".to_string());
            tx.update(
                "clients",
                &id,
                serde_json::json!({
                    "denominazione": &company.denominazione,
                    "nome": &company.nome,
                    "cognome": &company.cognome,
                    "codice_fiscale": &company.codice_fiscale,
                    "regime_fiscale": &company.regime_fiscale,
                    "indirizzo": &company.indirizzo,
                    "numero_civico": &company.numero_civico,
                    "cap": &company.cap,
                    "comune": &company.comune,
                    "provincia": &company.provincia,
                    "nazione": &company.nazione,
                    "telefono": &company.telefono,
                    "email": &company.email,
                    "pec": &company.pec,
                    "codice_destinatario": preserved_cd,
                }),
            )
            .await
            .map_err(|e| e.to_string())?;
        } else {
            tx.insert(
                "clients",
                serde_json::json!({
                    "id": &client_id,
                    "id_paese": &company.id_paese,
                    "id_codice": &company.id_codice,
                    "denominazione": &company.denominazione,
                    "nome": &company.nome,
                    "cognome": &company.cognome,
                    "codice_fiscale": &company.codice_fiscale,
                    "regime_fiscale": &company.regime_fiscale,
                    "indirizzo": &company.indirizzo,
                    "numero_civico": &company.numero_civico,
                    "cap": &company.cap,
                    "comune": &company.comune,
                    "provincia": &company.provincia,
                    "nazione": &company.nazione,
                    "telefono": &company.telefono,
                    "email": &company.email,
                    "pec": &company.pec,
                    "codice_destinatario": "0000000",
                }),
            )
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())?;

    Ok(settings)
}

/// Get the absolute path to the local data directory (~/.eattura).
#[tauri::command]
pub async fn get_data_directory(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let data_dir = home.join(".eattura");
    Ok(data_dir.to_string_lossy().to_string())
}

/// Open the local data directory (~/.eattura) in the system file manager (Finder / Explorer).
#[tauri::command]
pub async fn open_data_directory(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let data_dir = home.join(".eattura");
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let path_str = data_dir.to_string_lossy().to_string();
    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_store(name: &str) -> (crate::storage::FileStore, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "eattura-test-settings-{}-{}",
            name,
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("index.json");
        let store = crate::storage::FileStore::open(path).unwrap();
        (store, dir)
    }

    #[tokio::test]
    async fn test_settings_default_and_roundtrip() {
        let (store, _dir) = test_store("roundtrip");

        // 1. Initial settings are empty
        let initial = get_settings_store(&store).await.unwrap();
        assert!(initial.company.is_none());
        assert!(initial.pec.is_none());

        // 2. Save settings
        let settings = AppSettings {
            company: Some(CompanySettings {
                denominazione: Some("My Company SRL".to_string()),
                nome: None,
                cognome: None,
                id_paese: "IT".to_string(),
                id_codice: "99988877769".to_string(),
                codice_fiscale: Some("99988877769".to_string()),
                regime_fiscale: "RF01".to_string(),
                indirizzo: "Corso Italia 10".to_string(),
                numero_civico: Some("10".to_string()),
                cap: "20100".to_string(),
                comune: "Milano".to_string(),
                provincia: Some("MI".to_string()),
                nazione: "IT".to_string(),
                telefono: Some("021234567".to_string()),
                email: Some("fatture@mycompany.it".to_string()),
                pec: Some("mycompany@pec.it".to_string()),
            }),
            pec: Some(PecSettings {
                email: "mycompany@pec.it".to_string(),
                imap_host: "imaps.pec.it".to_string(),
                imap_port: 993,
                smtp_host: "smtps.pec.it".to_string(),
                smtp_port: 465,
                sdi_address: None,
            }),
            tax_profile: Some(TaxProfileSettings {
                regime: "flat_rate".to_string(),
                ateco_code: Some("621000".into()),
                activity_sector: "professional".to_string(),
                custom_profitability_percent: None,
                startup: true,
                activity_start_year: Some(2025),
                social_security_fund: "inps_merchants".to_string(),
                inps_discount: "flat_rate_35_percent".to_string(),
                other_mandatory_coverage: false,
                pre_1996_seniority: false,
                isa_subject: true,
                vat_periodicity: "exempt".to_string(),
                auto_deduct_social_security: true,
            }),
        };

        let saved = update_settings_store(&store, settings).await.unwrap();
        assert_eq!(saved.company.as_ref().unwrap().comune, "Milano");
        assert_eq!(
            saved
                .tax_profile
                .as_ref()
                .unwrap()
                .social_security_fund
                .as_str(),
            "inps_merchants"
        );

        // 3. Reload settings from disk
        let reloaded = get_settings_store(&store).await.unwrap();
        assert_eq!(
            reloaded.tax_profile.as_ref().unwrap().ateco_code.as_deref(),
            Some("62.10.00")
        );
        assert_eq!(reloaded.company.as_ref().unwrap().id_codice, "99988877769");
        assert_eq!(reloaded.pec.as_ref().unwrap().imap_host, "imaps.pec.it");
        assert_eq!(reloaded.pec.as_ref().unwrap().smtp_port, 465);
        assert_eq!(
            reloaded.tax_profile.as_ref().unwrap().inps_discount,
            "flat_rate_35_percent"
        );
        assert_eq!(
            reloaded.pec.as_ref().unwrap().sdi_recipient(),
            common::pec::SDI_PEC_ADDRESS
        );

        // 4. Verify company was automatically synced into clients directory
        let client_rows = store
            .read(
                "clients",
                "tax_identity",
                vec![serde_json::json!("IT"), serde_json::json!("99988877769")],
                "",
            )
            .await
            .fetch_optional()
            .await
            .unwrap();
        assert!(client_rows.is_some());
        let client = client_rows.unwrap();
        assert_eq!(client.get::<String>("denominazione"), "My Company SRL");
    }

    #[tokio::test]
    async fn test_personal_issuer_is_persisted_as_name_and_surname() {
        let (store, _dir) = test_store("personal-issuer");
        let settings = AppSettings {
            company: Some(CompanySettings {
                denominazione: None,
                nome: Some("Mario".into()),
                cognome: Some("Rossi".into()),
                id_paese: "IT".into(),
                id_codice: "12345678903".into(),
                codice_fiscale: Some("RSSMRA80A01H501U".into()),
                regime_fiscale: "RF19".into(),
                indirizzo: "Via Roma".into(),
                numero_civico: None,
                cap: "00100".into(),
                comune: "Roma".into(),
                provincia: Some("RM".into()),
                nazione: "IT".into(),
                telefono: None,
                email: None,
                pec: None,
            }),
            pec: None,
            tax_profile: None,
        };

        update_settings_store(&store, settings).await.unwrap();
        let reloaded = get_settings_store(&store).await.unwrap();
        let company = reloaded.company.unwrap();
        assert_eq!(company.nome.as_deref(), Some("Mario"));
        assert_eq!(company.cognome.as_deref(), Some("Rossi"));
        assert!(company.denominazione.is_none());

        let client = store
            .read(
                "clients",
                "tax_identity",
                vec![serde_json::json!("IT"), serde_json::json!("12345678903")],
                "",
            )
            .await
            .fetch_one()
            .await
            .unwrap();
        assert_eq!(
            client.get::<Option<String>>("nome").as_deref(),
            Some("Mario")
        );
        assert_eq!(
            client.get::<Option<String>>("cognome").as_deref(),
            Some("Rossi")
        );
        assert!(client.get::<Option<String>>("denominazione").is_none());
    }

    #[test]
    fn old_pec_settings_use_first_send_address_and_assigned_address_is_preserved() {
        let mut pec: PecSettings = serde_json::from_str(
            r#"{"email":"user@pec.example.it","imap_host":"imap.example.it","imap_port":993,"smtp_host":"smtp.example.it","smtp_port":465}"#,
        )
        .unwrap();
        assert_eq!(pec.sdi_recipient(), common::pec::SDI_PEC_ADDRESS);

        pec.sdi_address = Some(" sdi12@pec.fatturapa.it ".into());
        let reloaded: PecSettings =
            serde_json::from_str(&serde_json::to_string(&pec).unwrap()).unwrap();
        assert_eq!(reloaded.sdi_recipient(), "sdi12@pec.fatturapa.it");
    }
}
