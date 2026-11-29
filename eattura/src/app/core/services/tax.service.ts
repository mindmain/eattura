import { Injectable, inject } from "@angular/core";
import { isTauri } from "@tauri-apps/api/core";
import { TauriService } from "./tauri.service";
import type { AtecoActivityDto, TaxForecastRequest, TaxForecastResponse } from "../models/tax.model";

@Injectable({ providedIn: "root" })
export class TaxService {
  private readonly tauri = inject(TauriService);

  listAtecoActivities(): Promise<AtecoActivityDto[]> {
    return isTauri()
      ? this.tauri.invoke<AtecoActivityDto[]>("list_ateco_activities")
      : Promise.resolve([]);
  }

  calculateForecast(request: TaxForecastRequest = {}): Promise<TaxForecastResponse> {
    return this.tauri.invoke<TaxForecastResponse>("calculate_tax_forecast", {
      request,
    });
  }
}
