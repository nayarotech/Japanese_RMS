/** Typed access to submitted form fields (FormData values may be File objects; those count as empty). */
export function field(data: FormData, name: string): string {
  const v = data.get(name);
  return typeof v === "string" ? v : "";
}

export interface FormSubmitEvent {
  preventDefault(): void;
  currentTarget: HTMLFormElement;
}
