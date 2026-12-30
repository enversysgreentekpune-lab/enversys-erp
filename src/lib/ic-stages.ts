// I&C stages (kept separate so the project journey can use them without importing the whole I&C module)
export const IC_STAGES = ["MATERIAL_AT_SITE", "ERECTION", "PIPING_ELECTRICAL", "PRE_COMMISSIONING", "COMMISSIONING", "TRIAL_RUN", "PERFORMANCE_TEST", "HANDOVER"] as const;
export const IC_STAGE_LABEL: Record<string, string> = {
  MATERIAL_AT_SITE: "Material at site", ERECTION: "Erection & installation", PIPING_ELECTRICAL: "Piping & electrical", PRE_COMMISSIONING: "Pre-commissioning checks",
  COMMISSIONING: "Commissioning", TRIAL_RUN: "Trial run", PERFORMANCE_TEST: "Performance test", HANDOVER: "Handover",
};
