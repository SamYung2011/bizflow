// The case sidebar has a second, independent user search.
export async function selectAssistUser(page, name, query = name) {
  const assist = page.locator('.nb-assist');
  await assist.locator('.assist-search input').fill(query);
  await assist.locator('.assist-search button[type="submit"]').click();
  await assist.locator('.assist-users button').filter({ hasText: name }).click();
}
