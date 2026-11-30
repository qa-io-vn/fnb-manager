/**
 * The address of Quản lý → Thực đơn và giá → Giao hàng (ADR-078). Kept apart from the page and its model, so the
 * menu page links to it and the router names it without loading the page, which is loaded when it is opened.
 */
export const DELIVERY_SETTINGS_PATH = "/quan-ly/giao-hang";
