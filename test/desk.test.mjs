import test from 'node:test';
import assert from 'node:assert/strict';
import {screenRows} from '../public/screener-model.mjs';
const rows=[
  {ticker:'A',operatingYoy:15,previousOperatingYoy:10,per:9,perPercentile:20,drawdown12m:-5,revenueYoy:20,opm:15,marginDelta:2,roe:12,ttmPer:6,sector:'반도체'},
  {ticker:'B',operatingYoy:15,previousOperatingYoy:15,per:8,perPercentile:20.01,drawdown12m:-5.1,revenueYoy:19.99,opm:16,ttmPer:9},
  {ticker:'C',operatingGrowthStatus:'흑자전환',ttmPer:null,operatingYoy:null,previousOperatingYoy:2,per:null,perPercentile:10},
  {ticker:'D',operatingYoy:-3,previousOperatingYoy:-4,perPercentile:null,drawdown12m:null}
];
const match=(preset,filters={})=>screenRows(rows,{preset,...filters}).map(r=>r.ticker);
test('quick screens use exact boundaries and never classify missing values as zero',()=>{
  for(const preset of ['accel','cheap','peak','quality'])assert.deepEqual(match(preset),['A']);
  assert.deepEqual(match('turn'),['C']);
  assert.deepEqual(match('star',{stars:['A','C'],sector:'반도체'}),['A']);
  assert.deepEqual(match('star'),[]);
});
test('TTM and annual PER remain distinct; earnings quality filters compose',()=>{
  assert.deepEqual(match('all',{ttmMax:6,roeMin:12,marginMin:2}),['A']);
  assert.deepEqual(match('all',{ttmMax:5}),[]);
  assert.deepEqual(screenRows(rows,{}, {key:'ttmPer',direction:'desc'}).map(r=>r.ticker),['B','A','C','D']);
});