import { mergeCatalogs } from "@fnb/zalo-mini";
import loyaltyVi from "../loyalty/i18n/vi.json";
import shiftVi from "../shift/i18n/vi.json";
import teamVi from "../team/i18n/vi.json";
import vi from "./vi.json";

/** The staff app's own Vietnamese messages (the shared ones are added by catalog.ts and boot.ts). */
export const vietnamese = mergeCatalogs(vi, shiftVi, loyaltyVi, teamVi);
