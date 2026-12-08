/** Canadian NANP area codes. */
export const CANADA_AREA_CODES: ReadonlySet<string> = new Set(
  (
    "204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 431 437 438 450 468 474 506 514 519 " +
    "548 579 581 584 587 604 613 639 647 672 683 705 709 742 778 780 782 807 819 825 867 873 879 902 905"
  ).split(" "),
);

/** US territories that share the +1 plan (Puerto Rico, US Virgin Islands, Guam, Northern Mariana Islands, American Samoa). */
export const US_TERRITORY_AREA_CODES: ReadonlySet<string> = new Set(["340", "670", "671", "684", "787", "939"]);

/** Other +1 countries and territories (mostly Caribbean). Premium-rate and SMS-pumping fraud concentrate here. */
export const OTHER_NANP_AREA_CODES: ReadonlySet<string> = new Set(
  "242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876".split(" "),
);

/** Premium-rate and other non-geographic area codes that must never receive a verification text. */
export const PREMIUM_AREA_CODES: ReadonlySet<string> = new Set(["900", "976"]);

/** Toll-free area codes. They are not mobile numbers and cannot be a person's phone. */
export const TOLL_FREE_AREA_CODES: ReadonlySet<string> = new Set(["800", "833", "844", "855", "866", "877", "888"]);
