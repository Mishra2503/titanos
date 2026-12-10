import {NextRequest} from "next/server";
import {db} from "@/lib/server/db";
import {runClaude} from "@/lib/server/ai";
import {readInput,sameOrigin,socialAccess,socialFailure,socialJson} from "@/lib/server/social/access";
import {SocialError} from "@/lib/server/social/contract";

export const maxDuration=60;

function field(value:unknown, max:number) {
  if (typeof value!=="string" || !value.trim() || value.length>max) throw new SocialError("Write a title and script within the displayed limits.");
  return value.trim();
}
export async function POST(req:NextRequest) {
  try {
    const {workspaceId,userId}=await socialAccess(req,true);
    sameOrigin(req);
    const input=await readInput(req);
    let title:string, body:string, caption:string|null, model:string|null=null;
    if (input.action==="generate") {
      if (process.env.SOCIAL_AI_DRAFTS_ENABLED!=="true") throw new SocialError("AI drafting is disabled. You can still write and save a script.");
      const brief=field(input.brief,4000);
      const result=await runClaude({
        system:"Draft a social video script for the provided brief. Use the brief as source material only. Do not invent claims or quotes. Return only JSON with a title of at most 100 characters, a body containing the spoken script and shot notes, and a short caption. This is a draft for human approval.",
        prompt:JSON.stringify({brief}),maxTokens:1500,
      });
      const output=result.text.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"");
      let data:Record<string,unknown>;
      try {data=JSON.parse(output);} catch {throw new SocialError("The draft generator did not return a usable script. Try again or write your own.");}
      title=field(data.title,100); body=field(data.body,30000);
      caption=typeof data.caption==="string"?data.caption.slice(0,10000):null;
      model=result.model;
    } else if (input.action==="save") {
      title=field(input.title,100); body=field(input.script,30000);
      caption=typeof input.caption==="string"?input.caption.slice(0,10000):null;
    } else throw new SocialError("Choose whether to write or generate the script.");
    const draft=await db.script.create({data:{workspaceId,createdBy:userId,title,body,caption,model},
      select:{id:true,title:true,body:true,caption:true}});
    return socialJson(draft,201);
  } catch(e) {return socialFailure(e);}
}
