export function siteReaderUrl(id:string, address='/sites/'+id+'/') {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return
  try {
    const url = new URL(address, location.origin)
    if (url.origin === location.origin && !url.username && !url.password && !url.search && !url.hash &&
        url.pathname === '/sites/' + id + '/') return url.href
  } catch { return }
}
