// Where the loyalty screens are, in both builds (B6). The owner's decision of 2026-11-30 keeps one stamp card, the phone
// programme's ("Thẻ tích dấu"): its card and its member code sit at the same paths in the loyalty build and in the
// ordering build, so every "Xem thẻ" (join, receipt claim, counter claim, bills) and every "Mã thành viên" (the
// wallet, the store page, Tôi) opens the programme's card and the code the staff app reads (fnb-member, 6 digits).
// The ordering build keeps the stamp card of the Zalo account (customer_stamp_card, C07) and its code (C20, fnb-stamp,
// 8 digits, read by the counter) at paths of their own, reached only while the brand has that card on
// (stamp_card_settings.enabled).

/** The programme's card: the loyalty build's "Thẻ thành viên" tab, the ordering build's "Tích điểm" tab. */
export const CARD_PATH = "/the-thanh-vien";
/** The programme's member code (customer_member_code). */
export const CODE_PATH = "/ma-thanh-vien";
/** The ordering build only: the stamp card of the Zalo account (C07). */
export const ZALO_CARD_PATH = "/the-zalo";
/** The ordering build only: that card's member code (C20, customer_stamp_code). */
export const ZALO_CODE_PATH = "/ma-the-zalo";
