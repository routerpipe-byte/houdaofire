import type {Actor,PlayerInput} from './types';
import {CS_WEAPONS,UNIT} from './csWeapons';

export const WALK_SPEED=3.9,RUN_SPEED=5.6,CROUCH_SPEED=1.65;
/** Counter-Strike 1.6 movement: the held weapon sets the top speed (ReGameDLL_CS GetMaxSpeed, in units per second);
 * running is the default in every direction, walking (Shift) is 52% and ducking is one third of it. */
export const CS_WALK_FACTOR=.52,CS_DUCK_FACTOR=1/3;
export function playerMovementSpeed(actor:Actor,input:PlayerInput,dt:number):number {
 const top=(CS_WEAPONS[actor.weapon]?.maxSpeed??250)*UNIT;
 const running=!!input.sprint&&!actor.crouched&&!actor.climbing&&actor.health>0;
 const target=actor.crouched?top*CS_DUCK_FACTOR:running?top:top*CS_WALK_FACTOR;
 // The returned value is the speed the player asks for; the simulation turns it into velocity with friction and acceleration.
 void dt;const speed=target;
 actor.sprinting=running;actor.moveSpeed=speed;
 return speed;
}
