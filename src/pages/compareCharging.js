export function compareCharging(loads, {capacity, chargerKw, chargers, vehicles, seed, tariff=18, forecasts}) {
  let randomState=seed>>>0;
  function random() {
    randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;
    return randomState/4294967296;
  }
  const arrivals=Array.from({length:vehicles},(_,id)=>({
    id, arrival:Math.floor(random()*Math.max(1,loads.length*0.75)), energy:8+Math.floor(random()*23),
  })).sort((a,b)=>a.arrival-b.arrival||a.id-b.id);
  function run(capacityAware, forecast) {
    const queue=[];
    const active=[];
    let cursor=0, delivered=0, completed=0, peak=0, overload=0, maxQueue=0, occupiedMinutes=0;
    const waits=[];
    const frames=loads.map((load,minute)=>{
      while (arrivals[cursor]?.arrival===minute) {
        const vehicle=arrivals[cursor++];
        queue.push({...vehicle,remaining:vehicle.energy});
      }
      const headroom=Math.max(0,capacity-load);
      const predictedHeadroom=forecast ? Math.max(0,capacity-forecast[minute]) : headroom;
      const openingLimit=capacityAware ? Math.min(chargers,Math.ceil(predictedHeadroom/chargerKw)) : chargers;
      while (queue.length && active.length<openingLimit) {
        const next=queue.shift();
        waits.push(minute-next.arrival);
        next.bay=Array.from({length:chargers},(_,index)=>index).find(index=>!active.some(vehicle=>vehicle.bay===index));
        active.push(next);
      }
      maxQueue=Math.max(maxQueue,queue.length);
      occupiedMinutes+=active.length;
      let power=0;
      for (const vehicle of active) {
        const budget=capacityAware?headroom/Math.max(1,active.length):Math.max(0,headroom-power);
        const energy=Math.min(vehicle.remaining,chargerKw/60,budget/60);
        vehicle.remaining-=energy;delivered+=energy;power+=energy*60;
      }
      const bays=active.map(vehicle=>({id:vehicle.id,bay:vehicle.bay,remaining:vehicle.remaining}));
      const departures=bays.filter(vehicle=>vehicle.remaining<1e-8).map(vehicle=>vehicle.id);
      for(let index=active.length-1;index>=0;index--) {
        if(active[index].remaining<1e-8){active.splice(index,1);completed++;}
      }
      peak=Math.max(peak,load+power);
      if(load+power>capacity+1e-8) overload++;
      return {minute,queue:queue.length,charging:active.length,load,power,bays,departures,
        waiting:queue.slice(0,4).map(vehicle=>vehicle.id),headroom,forecast:forecast?.[minute]??null,openingLimit};
    });
    const deliveredByVehicle=arrivals.map(vehicle=>vehicle.energy-
      ([...queue,...active].find(entry=>entry.id===vehicle.id)?.remaining ?? (vehicle.arrival>=loads.length?vehicle.energy:0)));
    const squaredDelivery=deliveredByVehicle.reduce((sum,value)=>sum+value**2,0);
    const errors=forecast?.map((load,minute)=>load-loads[minute]);
    return {delivered,completed,peak,overload,maxQueue,utilization:occupiedMinutes/(loads.length*chargers),
      completion:completed/vehicles,cost:delivered*tariff,fairness:squaredDelivery?delivered**2/(vehicles*squaredDelivery):null,
      mae:errors?errors.reduce((sum,value)=>sum+Math.abs(value),0)/errors.length:null,
      rmse:errors?Math.sqrt(errors.reduce((sum,value)=>sum+value**2,0)/errors.length):null,
      unserved:Math.max(0,arrivals.reduce((sum,vehicle)=>sum+vehicle.energy,0)-delivered),
      averageWait:waits.length?waits.reduce((a,b)=>a+b,0)/waits.length:null,
      maxWait:waits.length?Math.max(...waits):null,frames};
  }
  return {arrivals,conventional:run(false),capacityAware:run(true),
    ...(forecasts&&{local:run(true,forecasts.local),federated:run(true,forecasts.federated)})};
}
