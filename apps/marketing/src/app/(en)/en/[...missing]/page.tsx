import { notFound } from "next/navigation";

/** Unknown paths render this language's not-found page inside its own layout. */
export default function Missing() {
  notFound();
}
