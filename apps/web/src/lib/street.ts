/** What people know a place by: "52 Kenmount Rd" of "52 Kenmount Rd, St. John's". Google's text. */
export const streetOf = ({ shortAddress }: { shortAddress?: string | undefined }): string | null =>
  shortAddress?.split(',')[0]?.trim() || null;
