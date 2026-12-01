import { getStore } from '@netlify/blobs';
import { makeServices } from './api.mjs';

export const config = { schedule: '17 * * * *' };

export default async function recordingSync() {
  await makeServices(getStore({ name: 'dcc', consistency: 'strong' })).scheduled();
  return new Response(null, { status: 204 });
}
