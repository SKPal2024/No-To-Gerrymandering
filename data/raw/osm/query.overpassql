[out:json][timeout:900][maxsize:1073741824];
area["ISO3166-2"="IN-WB"][admin_level=4]->.wb;
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|motorway_link|trunk_link|primary_link|secondary_link)$"](area.wb);
  way["railway"="rail"](area.wb);
  way["route"="ferry"](area.wb);
);
out tags geom qt;
