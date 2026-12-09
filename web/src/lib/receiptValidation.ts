// A history response is an untrusted projection, never an attempt command.
export const receiptOperationPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validReceiptDay(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
export function validReceiptTimestamp(value:unknown):value is string{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return false;
  const d=new Date(value.replace(' ','T')+'Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,19).replace('T',' ')===value;
}
