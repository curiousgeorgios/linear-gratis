// Bun cannot add export names to a module that another test file has already
// mocked, so every mock of public-view-issue-creation spreads these.
export const issueCreationStubs = {
  appendAttachmentMarkdown: (description?: string) => description,
  createIssueForPublicView: async () => ({ ok: false, status: 500, error: 'Not stubbed' }),
}
