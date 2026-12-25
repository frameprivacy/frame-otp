/** Canadian NANP area codes. */
export const CANADA_AREA_CODES: ReadonlySet<string> = new Set(
  (
    "204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 468 474 506 514 519 " +
    "548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942"
  ).split(" "),
);

/** US territories that share the +1 plan (Puerto Rico, US Virgin Islands, Guam, Northern Mariana Islands, American Samoa). */
export const US_TERRITORY_AREA_CODES: ReadonlySet<string> = new Set(["340", "670", "671", "684", "787", "939"]);

/** Other +1 countries and territories (mostly Caribbean). Premium-rate and SMS-pumping fraud concentrate here. */
export const OTHER_NANP_AREA_CODES: ReadonlySet<string> = new Set(
  "242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876".split(" "),
);

/** Premium-rate area codes that must never receive a verification text. */
export const PREMIUM_AREA_CODES: ReadonlySet<string> = new Set(["900", "976"]);

/** Toll-free area codes, including codes reserved for toll-free use. Not a person's phone. */
export const TOLL_FREE_AREA_CODES: ReadonlySet<string> = new Set(
  "800 822 833 844 855 866 877 880 881 882 883 884 885 886 887 888 889".split(" "),
);

/**
 * +1 codes that are not a place: personal and machine numbers, carrier and government services, Canadian
 * non-geographic services, and codes that are not available for assignment. They are not a person's mobile number.
 */
export const NON_GEOGRAPHIC_AREA_CODES: ReadonlySet<string> = new Set(
  (
    "500 521 522 523 524 525 526 527 528 529 532 533 535 538 542 543 544 545 546 547 549 550 552 553 554 555 556 558 " +
    "566 569 577 578 588 589 600 622 633 644 655 677 688 700 710 950 988"
  ).split(" "),
);

/** Region codes stored in {@link AREA_REGION}: 0 US, 1 CA, 2 US territory, 3 other NANP. */
export const AREA_REGION = new Uint8Array(1000);
/** Block reasons stored in {@link AREA_BLOCK}: 0 none, 1 premium, 2 toll-free, 3 non-geographic. */
export const AREA_BLOCK = new Uint8Array(1000);

function fill(set: ReadonlySet<string>, table: Uint8Array, value: number): void {
  for (const code of set) table[Number(code)] = value;
}

fill(CANADA_AREA_CODES, AREA_REGION, 1);
fill(US_TERRITORY_AREA_CODES, AREA_REGION, 2);
fill(OTHER_NANP_AREA_CODES, AREA_REGION, 3);
fill(PREMIUM_AREA_CODES, AREA_BLOCK, 1);
fill(TOLL_FREE_AREA_CODES, AREA_BLOCK, 2);
fill(NON_GEOGRAPHIC_AREA_CODES, AREA_BLOCK, 3);
