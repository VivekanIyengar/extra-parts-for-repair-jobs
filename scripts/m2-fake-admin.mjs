// Asks the separate invented Shopify the way the app's library asks the real one.
/** @param {string} address on this computer */
export const fakeAdmin = (address) => ({
  async graphql(query, { variables, signal } = {}) {
    const name = query.match(/(?:query|mutation)\s+(\w+)/)[1];
    const response = await fetch(address, {
      method: "POST",
      headers: { connection: "close" }, // a new line, so it always gets there
      body: JSON.stringify({ name, variables }),
      signal,
    });
    const reply = await response.json();
    if (!reply.data) throw new Error(reply.error);
    return { json: async () => reply };
  },
});
