"use client";
import { TableOrdering } from "../../../features/customer/TableOrdering";

export function PreviewScreen({ query }: { query: string }) {
  // The query string is the cache key: changing time / plan / hidden remounts with fresh state.
  return <TableOrdering key={query} token="preview" previewQuery={query} />;
}
