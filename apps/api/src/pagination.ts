import { invalid, type Ctx } from "./types";
export function page(c: Ctx, defaultSize = 25) {
  const size = Number(c.req.query("limit") ?? defaultSize),
    cursor = c.req.query("cursor") ?? "0";
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    size > 100 ||
    !/^\d{1,7}$/.test(cursor)
  )
    throw invalid("Use a valid page cursor and a limit of 1 to 100.");
  return { size, offset: Number(cursor) };
}
export function slicePage<T>(rows: T[], size: number, offset: number) {
  return {
    data: rows.slice(0, size),
    next_cursor: rows.length > size ? String(offset + size) : null,
  };
}
