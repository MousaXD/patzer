import type { MiddlewareHandler, ErrorHandler } from 'hono';
import { routePath } from 'hono/route';
import { HTTPException } from 'hono/http-exception';

// Log registered route templates, never request URLs, dynamic parameters,
// headers, or bodies. Unknown paths/static assets share a generic label.
export function requestAudit(write:(line:string)=>void=console.log):MiddlewareHandler {
  return async(c,next)=>{
    const start=performance.now();
    await next();
    const method=/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(c.req.method)?c.req.method:'OTHER';
    const route=routePath(c);
    const label=route&&route!=='*'&&route!=='/*'?route:'[fallback]';
    write(`[http] ${method} ${label} ${c.res.status} ${Math.round(performance.now()-start)}ms`);
  };
}

// Preserve explicit HTTP errors and the ordinary Hono 500 response, without
// dumping potentially sensitive request/provider payloads from thrown errors.
export const requestError:ErrorHandler=(err,c)=>{
  if(err instanceof HTTPException){
    const res=err.getResponse();return c.newResponse(res.body,res);
  }
  console.error('[http] unhandled_request_error');
  return c.text('Internal Server Error',500);
};
