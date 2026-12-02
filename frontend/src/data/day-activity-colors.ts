export function dayGoalTone(id:string) {
  const hash=[...id].reduce((value,ch)=>(value*31+ch.charCodeAt(0))>>>0,0);
  return 'day-tone-'+hash%4;
}
