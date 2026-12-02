// Load the bar renderer only for volume charts; share the same ECharts registry.
import { use } from 'echarts/core';
import { BarChart } from 'echarts/charts';
import Chart from './Chart';

use([BarChart]);

export default Chart;
