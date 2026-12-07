/** What an adapter for a licensed source must provide. */
export interface LicensedProvider {
  readonly id: string;
  /** product -> the partner's billable call kinds it makes, in order. */
  readonly products: Readonly<Record<string, readonly string[]>>;
  /** One live call. Throws when the partner fails; the meter then records "not billed". */
  call(kind: string, ctx: { propertyId: string }): Promise<Record<string, unknown>>;
}

export function productCallKinds(provider: LicensedProvider, product: string): readonly string[] | null {
  return provider.products[product] ?? null;
}
