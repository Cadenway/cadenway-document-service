/** The organization whose data a run of the erasure removes. */
export interface EraseOrganizationInput {
  // #region Properties
  /** The organization, in lower case: the one of the organization context of the run. */
  readonly organizationId: string;

  /** Aborted when the service stops: no batch starts after it. */
  readonly signal?: AbortSignal;
  // #endregion
}
