// The team page to join from the store being viewed (set by the store page, read by the footer and menu).
let slug: string | null = null;
export const setStoreJoin = (s: string | null) => { slug = s; };
export const getStoreJoin = () => slug;
