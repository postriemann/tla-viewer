------------------------------ MODULE DieHard ------------------------------
(***************************************************************************)
(* In the movie Die Hard 3, the heroes must measure out exactly 4 gallons  *)
(* of water using only a 5 gallon jug, a 3 gallon jug and a faucet.        *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  small,   \* Gallons of water in the 3 gallon jug.
  big      \* Gallons of water in the 5 gallon jug.

TypeOK == /\ small \in 0..3
          /\ big   \in 0..5

Init == /\ big = 0
        /\ small = 0

\* Fill a jug from the faucet.
FillSmall == /\ small' = 3
             /\ big' = big

FillBig == /\ big' = 5
           /\ small' = small

\* Pour a jug out onto the ground.
EmptySmall == /\ small' = 0
              /\ big' = big

EmptyBig == /\ big' = 0
            /\ small' = small

Min(m, n) == IF m < n THEN m ELSE n

\* Pour from one jug into the other until one is empty or the other is full.
SmallToBig == /\ big'   = Min(big + small, 5)
              /\ small' = small - (big' - big)

BigToSmall == /\ small' = Min(big + small, 3)
              /\ big'   = big - (small' - small)

Next == \/ FillSmall
        \/ FillBig
        \/ EmptySmall
        \/ EmptyBig
        \/ SmallToBig
        \/ BigToSmall

Spec == Init /\ [][Next]_<<big, small>>

(***************************************************************************)
(* TLC finds a solution by showing that this invariant can be violated.    *)
(***************************************************************************)
NotSolved == big # 4
=============================================================================
