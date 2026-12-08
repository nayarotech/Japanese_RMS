"use client";
/** Dine-in table QR page: the table's QR token in the URL; see TableOrdering. */
import { useParams } from "next/navigation";
import { TableOrdering } from "../../../features/customer/TableOrdering";

export default function TableOrderingPage() {
  const { token } = useParams<{ token: string }>();
  return <TableOrdering token={token} />;
}
