import {type DestinationKind,type Metric,SocialError} from "./contract";
import {bearer,json,query,type Transport} from "./http";
import {facebookGraph,linkedinHeaders} from "./oauth";

export async function accountMetrics(fetcher:Transport,kind:DestinationKind,id:string,access:string):Promise<Metric[]> {
  const values:Metric[]=[];
  const headers=bearer(access);
  function add(name:string,n:unknown,window?:string) {
    const value=typeof n==="string"&&/^\d+$/.test(n)?Number(n):n;
    if(typeof value==="number"&&Number.isFinite(value)&&value>=0) values.push({name,value,unit:"count",window});
  }
  if(kind==="youtube") {
    const r=await json<{items?:{id:string;statistics?:Record<string,unknown>}[]}>(fetcher,
      query("https://www.googleapis.com/youtube/v3/channels",{part:"statistics",mine:"true"}),{headers});
    if(r.items?.length!==1||r.items[0].id!==id) throw new SocialError("Reconnect the selected YouTube channel.","reconnect");
    const stats=r.items[0].statistics??{};
    add("Channel views",stats.viewCount);
    if(stats.hiddenSubscriberCount===false) add("Subscribers",stats.subscriberCount);
    add("Videos",stats.videoCount);
  } else if(kind==="linkedin_member"){
    if(process.env.SOCIAL_LINKEDIN_MEMBER_ANALYTICS!=="true") throw new SocialError("LinkedIn member analytics access is not enabled.");
    const r=await json<{elements?:{count:number}[]}>(fetcher,query("https://api.linkedin.com/rest/memberCreatorPostAnalytics",
      {q:"me",queryType:"IMPRESSION",aggregation:"TOTAL"}),{headers:linkedinHeaders(access)});
    add("Post impressions",r.elements?.[0]?.count,"Provider reporting window");
  } else if(kind==="linkedin_page"){
    const r=await json<{elements?:{totalShareStatistics?:Record<string,number>}[]}>(fetcher,
      query("https://api.linkedin.com/rest/organizationalEntityShareStatistics",{q:"organizationalEntity",organizationalEntity:id}),
      {headers:linkedinHeaders(access)});
    const stats=r.elements?.[0]?.totalShareStatistics;
    add("Organic post impressions",stats?.impressionCount,"Provider reporting window");
    add("Organic post reactions",stats?.likeCount,"Provider reporting window");
  } else if(kind==="facebook_page"){
    const stats=await json<{fan_count?:number;followers_count?:number}>(fetcher,
      query(facebookGraph+"/"+encodeURIComponent(id),{fields:"fan_count,followers_count"}),{headers});
    add("Page likes",stats.fan_count); add("Followers",stats.followers_count);
  } else if(kind==="x"){
    if(process.env.SOCIAL_X_ANALYTICS_ENABLED!=="true") throw new SocialError("X reporting is disabled until an API spending limit is set.");
    const r=await json<{data?:{public_metrics?:Record<string,number>}}>(fetcher,
      query("https://api.x.com/2/users/"+encodeURIComponent(id),{"user.fields":"public_metrics"}),{headers});
    add("Followers",r.data?.public_metrics?.followers_count);
    add("Posts",r.data?.public_metrics?.tweet_count);
  }
  return values;
}
