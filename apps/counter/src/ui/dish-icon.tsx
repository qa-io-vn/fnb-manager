import config from "virtual:counter-config";
import { BowlIcon, CupIcon } from "./icons";

/**
 * What stands for "a dish" where the counter has no picture of it (the "Món" tab, a tile of "Tạo đơn"): the brand's
 * choice (theme.dish_icon), and a cup for a brand that made none, as a drinks shop has it.
 */
export function DishIcon() {
	return config.theme?.dishIcon === "bowl" ? <BowlIcon /> : <CupIcon />;
}
