const comparable = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');

export function deliveryMapLinks(address, {neighborhood, city = 'Villa Ejemplo', department = 'Región Ejemplo', country = 'Colombia'} = {}) {
  const street = typeof address === 'string' ? address.trim() : '';
  if (!street) return null;
  const parts = [street];
  for (const area of [neighborhood, city, department, country]) {
    const value = typeof area === 'string' ? area.trim() : '';
    if (value && !comparable(parts.join(', ')).includes(comparable(value))) parts.push(value);
  }
  const query = parts.join(', ');
  const embed = new URL('https://www.google.com/maps');
  embed.search = new URLSearchParams({q: query, z: '16', output: 'embed', hl: 'es'}).toString();
  const search = new URL('https://www.google.com/maps/search/');
  search.search = new URLSearchParams({api: '1', query}).toString();
  const directions = new URL('https://www.google.com/maps/dir/');
  directions.search = new URLSearchParams({api: '1', destination: query}).toString();
  return {query, embed: embed.href, search: search.href, directions: directions.href};
}
