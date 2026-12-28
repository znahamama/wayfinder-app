# Demo script: outages and a closed road

Six outages and one closed road, shown in the browser. None needs a restart.

## Before you start

1. Set `VITE_ENABLE_GPS_SIM=true` in `.env`. Demo 5 and the closed road need it.
2. Run `npm run dev` and open `http://localhost:5173`.
3. The line at the top begins with "Development" and has a menu called **Fault**. While a fault is on, it says "Simulated fault" and its name.
4. In "Where are you starting from?" search for `Avalon Mall` and pick it.

The text for demos 1 to 6 is: `Drive me to Signal Hill, and I need gas on the way`

Set **Fault** back to "none" after each demo. Demo 6 does that by itself.

## 1. The model does not answer (`model_timeout`)

1. Set **Fault** to `model_timeout`.
2. Type the text and press **Plan trip**.

**What to see.** After 10 seconds: "Planning took too long. Your request is still here." with **Try AI again**. The text is still in the box.

3. Press **Pick stops yourself**. In "Search for a destination" type `Signal Hill`, press **Search** and pick it.

**What to see.** The route, with **Confirm trip**. Planning by hand works without the model.

## 2. The model gives an error (`model_error`)

1. Set **Fault** to `model_error`.
2. Press **Plan trip**.

**What to see.** Soon, and not after 10 seconds: "The assistant is unavailable right now. You can still search for your destination below." The text is still there.

## 3. Google Places is down (`places_down`)

1. Set **Fault** to `places_down`.
2. Press **Plan trip**. The assistant tries a second time, and then the turn ends.

**What to see.** "The maps service did not respond, so the places could not be checked. Your request is still here. Try again in a moment."

3. Press **Pick stops yourself** and search for the destination.

**What to see.** "The maps provider is unavailable." with **Retry**.

4. Set **Fault** to "none" and press **Retry**.

**What to see.** The places.

## 4. Google Routes is down while planning (`routes_down`)

1. Set **Fault** to `routes_down`.
2. Press **Plan trip**.

**What to see.** "The maps service did not respond, so no route could be computed. Your request is still here. Try again in a moment." There is no plan and nothing to confirm.

3. Press **Pick stops yourself**, search for the destination and pick it.

**What to see.** "The maps provider is unavailable." with **Retry**. There is no **Confirm trip**.

4. Set **Fault** to "none" and press **Retry**.

**What to see.** The route, with **Confirm trip**.

## 5. Google Routes goes down during navigation

1. With **Fault** at "none", plan the text, press **Review trip** and then **Confirm and start**.
2. Set **Fault** to `routes_down`.
3. In the "Simulated GPS" box press **Play**, and then **Wrong turn (simulated)**.

**What to see.** The button says "Looking for a side road…", then "Wrong turn coming… (simulated)". The car takes a wrong road at a junction, and the button says "On the wrong road (simulated)". After three positions away from the route: "Off route. No new route found, trying again. Go back to the shown route if you can." The old route stays on the map. The app tries again every 30 seconds. The car turns around later and comes back to the old route, and the message goes away. Press **Pause** to keep it on the screen.

4. Set **Fault** to "none". Wait until the button says "Wrong turn (simulated)" again and 30 seconds have passed since the last message. Then press it.

**What to see.** "Off route. Finding a new route…", then "New route ready". The car goes on from the wrong road along the new route.

A wrong turn is always driven at 1x and on real roads. Where no side road fits, the car drives on while the app looks for the next one. It may then say "No side road here. Try again further on."

5. **A "Continue" that fails.** Open **More trip actions**, press **Mark as arrived** and confirm it. Set **Fault** to `routes_down` and press **Continue to** Signal Hill.

**What to see.** "The maps provider is unavailable." with **Retry**.

6. Set **Fault** to "none" and press **Retry**.

**What to see.** The message is gone and the next stop is shown.

7. Open **More trip actions** and press **Cancel trip**.

`routes_down_nav` is the same fault, but it waits for the next start of a trip. It is meant for a server that starts with the fault.

## 6. One Google call fails, and the assistant recovers (`maps fail once`)

1. Set **Fault** to "maps fail once".
2. Press **Plan trip**.

**What to see.** A plan, as without a fault. The line at the top says "Google failed once. The assistant tried again and recovered.", and **Fault** is "none" again. Under **How we chose**, **Technical details**, the trace has a failed call and then one that worked.

If it says "The assistant did not recover.", the assistant gave up after the failure. Plan again: the fault is off.

## A closed road (simulated)

It does not use **Fault**. It uses real Google routes: up to 4 for the search and one for taking the way round.

1. Start at `The Rooms`. Plan a trip to the Avalon Mall without a stop, and press **Review trip** and **Confirm and start**.
2. **Before you press Play:** leave "Begins" at **1,400 m ahead** and press **Close the road (simulated)**. Then the closed part is at the same place every time.

**What to see.** A card "Road closed in" and the distance, with the line "Simulated for testing, not real". While the server searches: "Looking for a way round. Your trip goes on meanwhile." Then what the way round costs, such as "The way round takes 2 min longer.", and the new arrival. Under **Details** are both arrivals, "If the road were open" and "With the way round". The map shows the route in green, the way round in blue and the closed part in brown.

3. Press **Take the way round**, and then **Play**.

**What to see.** "New route: it goes round the closed part", and the car drives the new route.

Other things to show:

- **Keep my route:** "Your route goes through a simulated closure" and how far ahead it is, with **Look for a way round**.
- **Too late:** press Play first, and close the road 600 m ahead when the car is past the last side road. "No way round was found. It may be too late to turn off."
- **An outage:** set **Fault** to `routes_down` before you close the road. "The search for a way round failed. Your route has not changed." with **Try again**.

Traffic changes what Google returns, so the minutes can differ. If no way round is found, press **Look again**. There are 3 searches for a closure.

## Without the menu

The server can start with a fault: `FAULT_INJECT=places_down npm run dev`. The switch also works from a terminal. The Origin must be that of the web app:

```sh
curl -X POST http://localhost:3000/dev/fault -H 'Origin: http://localhost:5173' \
  -H 'Content-Type: application/json' -d '{"fault":"places_down"}'
```

`{"fault":null}` turns it off.
