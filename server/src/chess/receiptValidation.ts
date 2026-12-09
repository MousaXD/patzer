// Historical rows are data, not authority. Validate calendar fields by
// round-trip and bound stored JSON before parsing it. No reconstruction.
export function validReceiptDay(value:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
export function validReceiptTimestamp(value:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return false;
  const d=new Date(value.replace(' ','T')+'Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,19).replace('T',' ')===value;
}
export const receiptOperationPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
