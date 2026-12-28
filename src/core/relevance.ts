/**
 * The relevance of a result by its place, for a store whose search gives an order and no score. From 1 for the first down
 * towards 0, and 0 for one the query didn't match, which is there for its grade alone. Only comparable within one search.
 * `index` starts at 0. Leave out `matched` where nothing was asked.
 */
export const relevanceAt = (index: number, count: number, matched?: boolean): number => (matched === false ? 0 : count <= 1 ? 1 : 1 - index / count)
