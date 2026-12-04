export function createClient(endpoint: string, token: string): Client {
  return new Client(endpoint, token);
}
