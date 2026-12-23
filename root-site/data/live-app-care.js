import { getSupabaseClient } from "./auth.js";

export async function loadCareReviews(joined, client) {
  client ??= await getSupabaseClient();
  const { data, error } = await client.rpc("bizflow_app_care_queue", { p_joined: joined });
  if (error) throw error;
  return data;
}

export async function reviewCare(fields, client) {
  client ??= await getSupabaseClient();
  const { data, error } = await client.rpc("bizflow_app_care_review", fields);
  if (error) throw error;
  return data;
}
