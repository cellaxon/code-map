export type ErrorCode =
  | 'entryType'
  | 'gapGone'
  | 'nameRequired'
  | 'classNotFound'
  | 'classAmbiguous'
  | 'methodNotFound'
  | 'methodAmbiguous'
  | 'noBody'
  | 'severalImpl'
  | 'unknownEndpoints'
  | 'duplicate'
  | 'lineOutside'
  | 'noGap'
  | 'noClassGap'
  | 'reasonRequired'
  | 'noRecord'
  | 'recordBroken'
  | 'evidenceGone'
  | 'storeUnreadable'
  | 'storeVersion'
  | 'storeBusy'
  | 'unknownEndpoint'
  | 'unknownFile'
  | 'gitMissing'
  | 'gitNoRepository'
  | 'gitNoRef'
  | 'gitNoBase'
  | 'gitFailed'

/** An error meant for the user or the agent; the text for each code lives in shared/messages.ts. */
export class CodeMapError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly params: Record<string, string> = {},
  ) {
    super([code, ...Object.values(params)].join(': '))
    this.name = 'CodeMapError'
  }
}
